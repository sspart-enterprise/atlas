// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { IFsEntry, ILocalRpcPayload, ILocalRpcResult } from '@atlas/shared';
import { withJobEnv } from './env-file.js';
import { assertGlabHost } from './git.js';
import { clonePath } from './layout.js';

const exec = promisify(execFile);

/** Opens a folder in the machine's file browser; tests pass a recorder instead. */
export type Opener = (path: string) => Promise<string>;

export const systemOpener: Opener = async (path) => {
    const [bin, name] =
        process.platform === 'win32' ? ['explorer.exe', 'File Explorer'] : process.platform === 'darwin' ? ['open', 'Finder'] : ['xdg-open', 'file manager'];
    const child = spawn(bin, [path], { detached: true, stdio: 'ignore' });
    // A missing opener is an async 'error', not a throw; explorer.exe's exit code is meaningless.
    await new Promise<void>((res, rej) => {
        child.once('spawn', res);
        child.once('error', rej);
    });
    child.unref();
    return name;
};

async function children(path: string): Promise<IFsEntry[]> {
    const items = await readdir(path, { withFileTypes: true });
    return items
        .filter((i) => i.isDirectory() && !i.name.startsWith('.'))
        .map((i) => ({ name: i.name, is_directory: true }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

async function drives(): Promise<IFsEntry[]> {
    const found = await Promise.all(
        [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(async (c) => {
            const d = `${c}:\\`;
            return access(d).then(
                () => d,
                () => null,
            );
        }),
    );
    return found.filter((d): d is string => d !== null).map((d) => ({ name: d, is_directory: true }));
}

const MR_URL = /^https?:\/\/([^/@?#\s]+)\/(.+?)\/-\/merge_requests\/(\d+)/;

/** The MR as GitLab's REST API returns it, plus its failed jobs when its pipeline failed: what the server's REST read folds. */
async function glabMrView(url: string): Promise<ILocalRpcResult> {
    const m = MR_URL.exec(url);
    if (!m) throw new Error('Not a merge request URL');
    // The regex has no optional group: a match fills all three.
    const [host, path, iid] = [m[1]!.toLowerCase(), m[2]!, m[3]!];
    await assertGlabHost(host);
    // One argv token: a host can never be read as another flag. No shell.
    const api = async (endpoint: string) => (await exec('glab', ['api', `--hostname=${host}`, endpoint], { env: withJobEnv(process.env), timeout: 30_000, windowsHide: true })).stdout.toString();
    const project = `projects/${encodeURIComponent(path)}`;
    const mr = JSON.parse(await api(`${project}/merge_requests/${iid}`)) as { head_pipeline?: { id?: unknown; status?: string } | null };
    const pipeline = mr.head_pipeline;
    let failed_jobs: unknown = null;
    if (pipeline?.status === 'failed' && Number.isInteger(pipeline.id)) {
        failed_jobs = await api(`${project}/pipelines/${String(pipeline.id)}/jobs?scope[]=failed&per_page=100`).then(
            (out) => JSON.parse(out) as unknown,
            () => null,
        );
    }
    return { json: JSON.stringify({ mr, failed_jobs }) };
}

/** `local.rpc`: the standalone terminal's folder picker and Reveal, on this machine. */
export async function localRpc(workspace: string, p: ILocalRpcPayload, opener: Opener): Promise<ILocalRpcResult> {
    switch (p.op) {
        case 'fs.list': {
            const raw = p.path.trim();
            if (raw === '' || raw.toLowerCase() === 'drives') {
                return process.platform === 'win32' ? { path: '', parent: null, entries: await drives() } : { path: '/', parent: null, entries: await children('/') };
            }
            const abs = resolve(raw);
            const st = await stat(abs).catch(() => null);
            if (!st) throw new Error('Path not found');
            if (!st.isDirectory()) throw new Error('Path is not a directory');
            const parent = dirname(abs);
            return { path: abs, parent: parent === abs ? null : parent, entries: await children(abs) };
        }
        case 'fs.stat': {
            const abs = resolve(p.path.trim());
            const st = await stat(abs).catch(() => null);
            return { path: abs, exists: !!st, is_directory: !!st?.isDirectory() };
        }
        case 'fs.join':
            return { path: /:[\\/]$/.test(p.base) ? `${p.base}${p.name}` : join(p.base, p.name) };
        case 'fs.home':
            return { path: homedir() };
        case 'reveal': {
            const path = clonePath(workspace, { id: p.repo_id });
            if (!existsSync(path)) throw new Error(`This repo is not cloned on this runner yet (${path})`);
            return { path, opened_in: await opener(path) };
        }
        case 'gh.prView': {
            if (p.provider === 'gitlab') return glabMrView(p.url);
            // A URL, never an option: argv goes to gh as is, with no shell.
            if (!/^https?:\/\//.test(p.url)) throw new Error('Not a pull request URL');
            const { stdout } = await exec('gh', ['pr', 'view', p.url, '--json', p.fields.join(',')], { env: withJobEnv(process.env), timeout: 30_000, windowsHide: true });
            return { json: stdout };
        }
    }
}
