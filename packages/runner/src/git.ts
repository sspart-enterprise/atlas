// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type {
    ICheckoutPreparePayload,
    ICheckoutPrepareResult,
    IGitOpPayload,
    IGitOpResult,
    IRunnerRepo,
} from '@atlas/shared';
import { withJobEnv } from './env-file.js';
import { checkoutLayout, clonePath } from './layout.js';

const exec = promisify(execFile);

// The runner uses the user's own git credential helper, `gh`/`glab` login
// and commit identity. Only GIT_TERMINAL_PROMPT=0 is kept, so a missing login
// fails fast instead of hanging a job on a prompt nobody sees.
function gitEnv(): NodeJS.ProcessEnv {
    // The env file carries HTTPS_PROXY and friends into every push and clone.
    return withJobEnv(process.env, { GIT_TERMINAL_PROMPT: '0' });
}

async function git(cwd: string, args: string[], timeoutMs = 300_000): Promise<string> {
    const { stdout } = await exec('git', ['-C', cwd, ...args], { env: gitEnv(), timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    return stdout.toString();
}

async function gitOk(cwd: string, args: string[]): Promise<boolean> {
    try {
        await git(cwd, args);
        return true;
    } catch {
        return false;
    }
}

function errText(err: unknown): string {
    const e = err as { stderr?: string | Buffer; message?: string };
    const stderr = e.stderr ? e.stderr.toString().trim() : '';
    return stderr || e.message || String(err);
}

// The per-repo git lock lives on the runner now, since the clone is local.
const locks = new Map<string, Promise<unknown>>();

export function withRepoLock<T>(repoId: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(repoId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    locks.set(repoId, next.catch(() => undefined));
    return next;
}

/** Atlas's per-run files never reach a commit: kept out through the clone's own exclude file. */
const EXCLUDES = ['.atlas/', '.claude/commands/atlas-*', '.github/agents/atlas-*', '.github/prompts/atlas-*'];

function ensureExcludes(clone: string): void {
    const file = join(clone, '.git', 'info', 'exclude');
    mkdirSync(dirname(file), { recursive: true });
    const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const missing = EXCLUDES.filter((line) => !current.split(/\r?\n/).includes(line));
    if (missing.length) appendFileSync(file, `${current.endsWith('\n') || current === '' ? '' : '\n'}${missing.join('\n')}\n`);
}

export async function ensureClone(workspace: string, repo: IRunnerRepo, log: (line: string) => void): Promise<string> {
    const clone = clonePath(workspace, repo);
    if (existsSync(join(clone, '.git'))) {
        log(`${repo.name}: fetching`);
        await git(clone, ['fetch', '--prune', 'origin']);
    } else {
        log(`${repo.name}: cloning ${repo.url}`);
        mkdirSync(dirname(clone), { recursive: true });
        await exec('git', ['clone', '--no-checkout', '--', repo.url, clone], { env: gitEnv(), timeout: 1_800_000, windowsHide: true });
    }
    ensureExcludes(clone);
    return clone;
}

async function commitPending(path: string, message: string): Promise<string | null> {
    const status = await git(path, ['status', '--porcelain']);
    if (!status.trim()) return null;
    try {
        await git(path, ['add', '-A']);
        await git(path, ['commit', '-q', '-m', message]);
        return 'committed leftover changes';
    } catch (err) {
        return `could not commit leftover changes: ${errText(err)}`;
    }
}

/**
 * Create the run's checkout, or bring an existing one onto the latest default
 * branch (`checkout.prepare`). Lazily clones each repo the first
 * time this runner works on it.
 */
export async function prepareCheckout(
    workspace: string,
    payload: ICheckoutPreparePayload,
    log: (line: string) => void,
): Promise<ICheckoutPrepareResult> {
    const layout = checkoutLayout(workspace, payload);
    let fresh = false;
    for (const repo of payload.repos) {
        const path = layout.paths[repo.id];
        /* v8 ignore next -- the layout names every repo it was given */
        if (!path) continue;
        await withRepoLock(repo.id, async () => {
            const clone = await ensureClone(workspace, repo, log);
            const base = `origin/${repo.default_branch}`;
            if (existsSync(join(path, '.git'))) {
                if (payload.commit_message) {
                    const committed = await commitPending(path, payload.commit_message);
                    if (committed) log(`${repo.name}: ${committed}`);
                }
                try {
                    await git(path, ['rebase', base]);
                } catch (err) {
                    await gitOk(path, ['rebase', '--abort']);
                    throw new Error(`${repo.name}: could not rebase ${payload.branch} onto ${base}: ${errText(err)}`);
                }
                return;
            }
            fresh = true;
            mkdirSync(dirname(path), { recursive: true });
            const local = await gitOk(clone, ['rev-parse', '--verify', '--quiet', `refs/heads/${payload.branch}`]);
            const remote = !local && (await gitOk(clone, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${payload.branch}`]));
            const args = local
                ? ['worktree', 'add', path, payload.branch]
                : ['worktree', 'add', '-b', payload.branch, path, remote ? `origin/${payload.branch}` : base];
            await git(clone, args);
            log(`${repo.name}: checked out ${payload.branch} at ${path}`);
            if (payload.push_upstream && !remote) {
                // Publishing the branch early is a convenience; End pushes it anyway.
                if (!(await gitOk(path, ['push', '-u', 'origin', payload.branch]))) log(`${repo.name}: could not publish ${payload.branch} yet`);
            }
        });
    }
    return { cwd: layout.cwd, paths: layout.paths, freshly_created: fresh };
}

async function push(path: string, target: string, base: string): Promise<IGitOpResult> {
    const attempt = async (): Promise<IGitOpResult> => {
        const { stderr } = await exec('git', ['-C', path, 'push', 'origin', `HEAD:refs/heads/${target}`], {
            env: gitEnv(),
            timeout: 600_000,
            windowsHide: true,
        });
        const upToDate = /Everything up-to-date/i.test(stderr.toString());
        return { pushed: !upToDate, already_up_to_date: upToDate, message: null };
    };
    try {
        return await attempt();
    } catch (err) {
        const text = errText(err);
        if (!/non-fast-forward|fetch first|rejected/i.test(text)) return { pushed: false, already_up_to_date: false, message: text };
        // Someone pushed meanwhile: replay onto theirs once, then try again.
        try {
            await git(path, ['fetch', 'origin']);
            await git(path, ['rebase', `origin/${target === base ? base : target}`]);
            return await attempt();
        } catch (retryErr) {
            await gitOk(path, ['rebase', '--abort']);
            return { pushed: false, already_up_to_date: false, message: errText(retryErr) };
        }
    }
}

async function openPr(path: string, branch: string, base: string, title: string, body: string): Promise<IGitOpResult> {
    const gh = (args: string[]) => exec('gh', args, { cwd: path, env: gitEnv(), timeout: 120_000, windowsHide: true });
    try {
        const { stdout } = await gh(['pr', 'create', '--base', base, '--head', branch, '--title', title, '--body', body]);
        return { url: stdout.toString().trim().split(/\s+/).pop() ?? null };
    } catch (err) {
        const text = errText(err);
        if (!/already exists/i.test(text)) return { url: null, message: text };
        try {
            await gh(['pr', 'edit', branch, '--title', title, '--body', body]);
            const { stdout } = await gh(['pr', 'view', branch, '--json', 'url', '--jq', '.url']);
            return { url: stdout.toString().trim() };
        } catch (editErr) {
            return { url: null, message: errText(editErr) };
        }
    }
}

/**
 * GITLAB_TOKEN reaches whatever host glab is pointed at, so glab only ever
 * talks to the host it is configured for (`glab config get host`: GITLAB_HOST,
 * else its config, else its default), whatever host the server named.
 */
export async function assertGlabHost(host: string): Promise<void> {
    const { stdout } = await exec('glab', ['config', 'get', 'host'], { env: gitEnv(), timeout: 15_000, windowsHide: true });
    const own = stdout.toString().trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
    if (host.toLowerCase() !== own) throw new Error(`${host} is not the GitLab host this runner's glab uses (${own}). Set GITLAB_HOST on the runner to change it.`);
}

/** `host[:port]` of an http(s) URL; anything else (a path, `git@host:`) as written, which no host equals. */
function urlHost(url: string): string {
    try {
        // `C:\repo` parses as a URL with no host.
        return new URL(url).host || url;
    } catch {
        return url;
    }
}

const MR_URL = /https?:\/\/\S+\/-\/merge_requests\/\d+/g;

/** `--repo` names the project the server asked for, so glab talks to the host just checked, not whatever the checkout's remote says. */
async function openMr(path: string, repoUrl: string, branch: string, base: string, title: string, body: string): Promise<IGitOpResult> {
    // GLAB_NO_PROMPT (NO_PROMPT is deprecated): glab asks nothing a job could never answer.
    const glab = (args: string[]) => exec('glab', args, { cwd: path, env: { ...gitEnv(), GLAB_NO_PROMPT: 'true' }, timeout: 120_000, windowsHide: true });
    try {
        await assertGlabHost(urlHost(repoUrl));
        const { stdout } = await glab(['mr', 'create', '--repo', repoUrl, '--source-branch', branch, '--target-branch', base, '--title', title, '--description', body, '--yes']);
        const out = stdout.toString();
        const url = out.match(MR_URL)?.pop();
        return url ? { url } : { url: null, message: `glab printed no merge request URL: ${out.trim()}` };
    } catch (err) {
        const text = errText(err);
        if (!/already exists/i.test(text)) return { url: null, message: text };
        try {
            await glab(['mr', 'update', branch, '--repo', repoUrl, '--title', title, '--description', body]);
            const { stdout } = await glab(['mr', 'view', branch, '--repo', repoUrl, '--output', 'json']);
            return { url: (JSON.parse(stdout.toString()) as { web_url: string }).web_url };
        } catch (editErr) {
            return { url: null, message: errText(editErr) };
        }
    }
}

/** Never rejects: a non-zero exit (`diff --no-index` differing, a missing ref) is an answer, not a failure. */
async function gitExec(path: string, args: string[]): Promise<IGitOpResult> {
    if (!existsSync(path)) throw new Error(`The checkout is not on this runner (${path})`);
    try {
        const { stdout, stderr } = await exec('git', ['-C', path, ...args], {
            env: gitEnv(),
            timeout: 120_000,
            maxBuffer: 64 * 1024 * 1024,
            encoding: 'buffer',
            windowsHide: true,
        });
        return { code: 0, stdout_b64: stdout.toString('base64'), stderr: stderr.toString('utf8') };
    } catch (err) {
        const e = err as { code?: number | string; stdout?: Buffer; stderr?: Buffer; message?: string };
        return { code: typeof e.code === 'number' ? e.code : -1, stdout_b64: (e.stdout ?? Buffer.alloc(0)).toString('base64'), stderr: e.stderr?.toString('utf8') ?? e.message ?? '' };
    }
}

/** `git.op`: one git step on one repo of the run's checkout. */
export async function gitOp(workspace: string, payload: IGitOpPayload): Promise<IGitOpResult> {
    const layout = checkoutLayout(workspace, payload);
    const repo = payload.repos.find((r) => r.id === payload.repo_id);
    const path = layout.paths[payload.repo_id];
    if (!repo || !path) throw new Error(`Repo ${payload.repo_id} is not part of this run`);
    return withRepoLock(repo.id, async () => {
        switch (payload.op) {
            case 'commitPending':
                return { message: existsSync(path) ? await commitPending(path, payload.message) : null };
            case 'hasChanges':
                // False only when git proves the branch has nothing beyond its base.
                return { changed: !(await gitOk(path, ['diff', '--quiet', `origin/${payload.base}`, 'HEAD', '--', '.', ':!.gitignore'])) };
            case 'push':
                return push(path, payload.target, repo.default_branch);
            case 'openPr':
                return payload.provider === 'gitlab'
                    ? openMr(path, repo.url, payload.branch, payload.base, payload.title, payload.body)
                    : openPr(path, payload.branch, payload.base, payload.title, payload.body);
            case 'exec':
                return gitExec(path, payload.args);
            case 'cleanup': {
                const clone = clonePath(workspace, repo);
                if (existsSync(path)) await gitOk(clone, ['worktree', 'remove', '--force', path]);
                rmSync(path, { recursive: true, force: true });
                await gitOk(clone, ['worktree', 'prune']);
                await gitOk(clone, ['branch', '-D', payload.branch]);
                if (layout.workspace && payload.repos.every((r) => !existsSync(layout.paths[r.id] ?? ''))) {
                    rmSync(layout.workspace, { recursive: true, force: true });
                }
                return { message: null };
            }
        }
    });
}
