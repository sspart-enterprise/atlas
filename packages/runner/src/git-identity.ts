// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile } from 'node:child_process';
import { createSign } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { GitIdentityNameSchema, type IRunnerRepo, type RunnerJobType } from '@atlas/shared';
import type { IGitIdentity } from './config.js';
import { maskSecret, withIdentityEnv, withJobEnv } from './env-file.js';

// Git identities (ADR 0066): a job whose repos name one gets that identity's
// login and author through its environment. The secret is read on this machine
// when a job needs it; the server only knows the name. Every failure throws:
// a job never falls back to another login.

const exec = promisify(execFile);
const API = 'https://api.github.com';
const HOST = 'github.com';

type RepoRef = Pick<IRunnerRepo, 'url' | 'identity'>;

interface ILogin {
    token: string;
    /** Commit author. */
    name: string;
    email: string;
}

async function github<T>(path: string, token: string, body?: unknown): Promise<T> {
    const res = await fetch(`${API}${path}`, {
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'atlas-runner', 'x-github-api-version': '2022-11-28' },
        signal: AbortSignal.timeout(30_000),
    });
    // The body is dropped: GitHub echoes ids there that do not belong in a job's error.
    if (!res.ok) throw Object.assign(new Error(`GitHub answered ${res.status} for ${path}`), { status: res.status });
    return (await res.json()) as T;
}

/** The bot folder: `app-config.json` with the App's `id`, and one `.pem` key. */
function readApp(folder: string): { id: number; pem: string } {
    if (!existsSync(folder)) throw new Error(`the folder ${folder} does not exist on this runner`);
    const config = join(folder, 'app-config.json');
    if (!existsSync(config)) throw new Error(`${config} does not exist on this runner`);
    const keys = readdirSync(folder).filter((f) => f.toLowerCase().endsWith('.pem'));
    if (keys.length !== 1) throw new Error(`${folder} must hold exactly one .pem key (found ${keys.length})`);
    let id: number;
    try {
        id = Number((JSON.parse(readFileSync(config, 'utf8')) as { id?: unknown }).id);
    } catch {
        throw new Error(`${config} is not valid JSON`);
    }
    if (!Number.isInteger(id) || id <= 0) throw new Error(`${config} has no numeric "id"`);
    return { id, pem: readFileSync(join(folder, keys[0] as string), 'utf8') };
}

function appJwt({ id, pem }: { id: number; pem: string }): string {
    const now = Math.floor(Date.now() / 1000);
    const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    // A minute back for clock skew; GitHub allows 10 minutes at most.
    const input = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 540, iss: id })}`;
    try {
        return `${input}.${createSign('RSA-SHA256').update(input).sign(pem, 'base64url')}`;
    } catch {
        throw new Error('the .pem file is not a usable private key');
    }
}

/** A bot token lives an hour; one this young is reused, so a run's git steps do not each ask GitHub for a new one. */
const REUSE_MS = 20 * 60_000;
const minted = new Map<string, { at: number; login: ILogin }>();

async function appLogin(folder: string, owner: string, repos: string[], reuse: boolean): Promise<ILogin> {
    // Read every time: a folder that is gone must fail the job, whatever is still in memory.
    const app = readApp(folder);
    const key = JSON.stringify([app.id, owner, [...repos].sort()]);
    const known = minted.get(key);
    if (reuse && known && Date.now() - known.at < REUSE_MS) return known.login;
    const at = Date.now();
    const jwt = appJwt(app);
    const { slug } = await github<{ slug: string }>('/app', jwt);
    const installation = await github<{ id: number }>(`/repos/${owner}/${repos[0] ?? ''}/installation`, jwt).catch((err: { status?: number }) => {
        if (err.status === 404) throw new Error(`the bot ${slug} is not installed on ${owner}/${repos[0] ?? ''}`);
        throw err;
    });
    // ponytail: valid for one hour and limited to the job's repos; git fails with a clear 401 in a job that pushes later than that.
    const { token } = await github<{ token: string }>(`/app/installations/${installation.id}/access_tokens`, jwt, { repositories: repos }).catch((err: { status?: number }) => {
        if (err.status === 422) throw new Error(`the bot ${slug} cannot access every one of ${repos.map((r) => `${owner}/${r}`).join(', ')}`);
        throw err;
    });
    maskSecret(token);
    const user = await github<{ id: number }>(`/users/${encodeURIComponent(`${slug}[bot]`)}`, token);
    const login = { token, name: `${slug}[bot]`, email: `${user.id}+${slug}[bot]@users.noreply.github.com` };
    minted.set(key, { at, login });
    return login;
}

async function ghLogin(login: string): Promise<ILogin> {
    // With a token in its env, gh would answer with that one instead of the login asked for.
    const { GH_TOKEN: _gh, GITHUB_TOKEN: _github, ...env } = withJobEnv(process.env);
    const token = await exec('gh', ['auth', 'token', '--hostname', HOST, '--user', login], { env, timeout: 15_000, windowsHide: true }).then(
        (r) => r.stdout.toString().trim(),
        () => '',
    );
    if (!token) throw new Error(`gh on this runner is not logged in to ${HOST} as ${login}`);
    maskSecret(token);
    const user = await github<{ id: number; login: string; name: string | null }>('/user', token);
    return { token, name: user.name || user.login, email: `${user.id}+${user.login}@users.noreply.github.com` };
}

function parseRepo(url: string): { owner: string; repo: string } | null {
    const m = /^(?:https?:\/\/(?:[^/@]+@)?|ssh:\/\/git@|git@)([^/:]+)[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url.trim());
    return m && m[1]?.toLowerCase() === HOST ? { owner: m[2] as string, repo: m[3] as string } : null;
}

/** git's own helper protocol; the token is read from the env, so it is never in argv or a config file. */
const helper = (i: number) => `!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$ATLAS_GIT_TOKEN_${i}"; }; f`;

/**
 * The environment that makes git (and `gh`, with `ghToken`) work as the identity `repos` name.
 * A job without `ghToken` (an AI CLI) can run long, so it gets a token with its whole hour left.
 * `main` is the repo a `gh` call is about: a bot's token covers one owner, and `gh` takes one token.
 */
export async function identityEnv(identities: readonly IGitIdentity[], repos: readonly RepoRef[], main: RepoRef | undefined, ghToken: boolean): Promise<Record<string, string>> {
    const named = repos.filter((r) => r.identity);
    const name = named[0]?.identity;
    if (!name) return {};
    const fail = (why: string) => new Error(`Git identity "${name}" cannot be used: ${why}.`);
    const identity = identities.find((i) => i.name === name);
    if (!identity) throw fail('it is not set up on this runner. Add it with `atlas-runner identity add`, then press Re-check on the runner page');
    const owners = new Map<string, string[]>();
    for (const r of named) {
        const at = parseRepo(r.url);
        if (!at) throw fail(`${r.url} is not a ${HOST} repo`);
        owners.set(at.owner, [...(owners.get(at.owner) ?? []), at.repo]);
    }
    try {
        const env: Record<string, string> = {};
        // Emptied first: a helper from the machine's config (keychain, gh) would answer with its own login.
        const config: Array<[string, string]> = [[`credential.https://${HOST}.helper`, '']];
        const mainOwner = (main && parseRepo(main.url)?.owner) ?? [...owners.keys()][0];
        const own = identity.type === 'gh' ? await ghLogin(identity.login) : null;
        let i = 0;
        for (const [owner, names] of owners) {
            const login = own ?? (await appLogin((identity as { folder: string }).folder, owner, names, ghToken));
            env[`ATLAS_GIT_TOKEN_${i}`] = login.token;
            config.push([`credential.https://${HOST}/${owner}.helper`, helper(i)]);
            if (owner === mainOwner) {
                Object.assign(env, { GIT_AUTHOR_NAME: login.name, GIT_AUTHOR_EMAIL: login.email, GIT_COMMITTER_NAME: login.name, GIT_COMMITTER_EMAIL: login.email });
                if (ghToken) env['GH_TOKEN'] = login.token;
            }
            i++;
        }
        // An ssh remote would sign in with the machine's key.
        for (const ssh of [`git@${HOST}:`, `ssh://git@${HOST}/`]) config.push([`url.https://${HOST}/.insteadOf`, ssh]);
        // Added after any config the machine already passes this way.
        const base = Number(withJobEnv(process.env)['GIT_CONFIG_COUNT']) || 0;
        config.forEach(([key, value], n) => {
            env[`GIT_CONFIG_KEY_${base + n}`] = key;
            env[`GIT_CONFIG_VALUE_${base + n}`] = value;
        });
        env['GIT_CONFIG_COUNT'] = String(base + config.length);
        return env;
    } catch (err) {
        throw fail((err as Error).message);
    }
}

/** Jobs that start an AI CLI: Copilot signs in with `GH_TOKEN`, so the identity's must not be there. */
const AI_JOBS: readonly RunnerJobType[] = ['agent.run', 'terminal', 'prompt.oneshot'];

interface IRepoPayload {
    op?: string;
    repos?: RepoRef[];
    repo?: RepoRef;
    repo_id?: string;
    checkout?: { repos: RepoRef[] } | null;
    url?: string;
    identity?: string | null;
}

/** Runs a job with the identity its repos name; one that names none runs with the machine's own login. */
export async function withJobIdentity<T>(identities: readonly IGitIdentity[], type: RunnerJobType, payload: unknown, fn: () => Promise<T>): Promise<T> {
    const p = (payload ?? {}) as IRepoPayload;
    // Removing a checkout touches no remote, and must work after an identity is gone.
    if (type === 'git.op' && p.op === 'cleanup') return fn();
    const pr = p.op === 'gh.prView' && p.identity ? { url: (p.url ?? '').replace(/\/pull\/.*$/, ''), identity: p.identity } : null;
    const repos = p.repos ?? p.checkout?.repos ?? (p.repo ? [p.repo] : pr ? [pr] : []);
    const main = (repos as Array<RepoRef & { id?: string }>).find((r) => r.id === p.repo_id) ?? repos[0];
    return withIdentityEnv(await identityEnv(identities, repos, main, !AI_JOBS.includes(type)), fn);
}

/** Checks a new identity against GitHub before it is saved; the name defaults to the bot's or the login's. */
export async function checkIdentity(input: { folder: string } | { login: string }, name?: string): Promise<IGitIdentity> {
    let identity: IGitIdentity;
    if ('folder' in input) {
        if (!isAbsolute(input.folder)) throw new Error('Give the bot folder as a full path.');
        const { slug } = await github<{ slug: string }>('/app', appJwt(readApp(input.folder)));
        identity = { name: name ?? slug, type: 'app', folder: input.folder };
    } else {
        await ghLogin(input.login);
        identity = { name: name ?? input.login, type: 'gh', login: input.login };
    }
    if (!GitIdentityNameSchema.safeParse(identity.name).success) throw new Error(`"${identity.name}" is not a valid name: letters, digits, dot, dash and underscore only.`);
    return identity;
}
