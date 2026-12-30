// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IGitIdentity } from './config.js';
import { maskEnvText, withJobEnv } from './env-file.js';
import { checkIdentity, identityEnv, withJobIdentity } from './git-identity.js';

// GitHub's API and `gh` are faked; git is real, so what it would sign in with is what is checked.

const root = mkdtempSync(join(tmpdir(), 'atlas-git-identity-'));
const folder = join(root, 'bot');
const bin = join(root, 'bin');
const home = join(root, 'home');
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
for (const d of [folder, bin, home]) mkdirSync(d);
writeFileSync(join(folder, 'app-config.json'), '{"id": 42}');
writeFileSync(join(folder, 'bot.pem'), pem);
// Answers for the login `ada` only, and with GH_TOKEN if it is ever given one.
writeFileSync(join(bin, 'gh'), '#!/bin/sh\n[ -n "$GH_TOKEN" ] && { echo "$GH_TOKEN"; exit 0; }\n[ "$6" = ada ] && { echo gho_ada_token_1; exit 0; }\nexit 1\n');
chmodSync(join(bin, 'gh'), 0o755);
// The machine's own login, as a keychain or `gh auth setup-git` leaves it.
writeFileSync(join(home, '.gitconfig'), '[credential]\n\thelper = "!f() { echo username=machine; echo password=machine-token; }; f"\n[credential "https://github.com"]\n\thelper = "!f() { echo username=machine; echo password=machine-gh; }; f"\n[user]\n\tname = Machine\n\temail = machine@example.com\n');
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BOT: IGitIdentity = { name: 'acme-bot', type: 'app', folder };
const ADA: IGitIdentity = { name: 'ada', type: 'gh', login: 'ada' };
const repo = (path: string, identity: string | null = 'acme-bot') => ({ url: `https://github.com/${path}.git`, identity });

let calls: Array<{ path: string; body: unknown }>;
let answers: Record<string, () => Response>;
let n = 0;
beforeEach(() => {
    calls = [];
    answers = {};
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env['PATH'] ?? ''}`);
    vi.stubEnv('HOME', home);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    vi.stubEnv('GIT_TERMINAL_PROMPT', '0');
    vi.stubEnv('GH_TOKEN', '');
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const path = url.replace('https://api.github.com', '');
        calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
        if (answers[path]) return answers[path]();
        if (path === '/app') return Response.json({ slug: 'acme-bot' });
        if (path === '/user') return Response.json({ id: 7, login: 'ada', name: 'Ada L' });
        if (path.startsWith('/users/')) return Response.json({ id: 99 });
        if (path.endsWith('/installation')) return Response.json({ id: path.includes('/other/') ? 2 : 1 });
        return Response.json({ token: `ghs_token_${path.split('/')[3]}_${++n}` });
    });
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

/** What git would sign in with, or null when it has nothing. */
function login(env: Record<string, string>, url: string): string | null {
    try {
        const out = execFileSync('git', ['credential', 'fill'], { cwd: root, env: { ...process.env, ...env }, input: `url=${url}\n\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
        return /^password=(.*)$/m.exec(out)?.[1] ?? null;
    } catch {
        return null;
    }
}

describe.skipIf(process.platform === 'win32')('git identities', () => {
    it('signs git and gh in as the bot, limited to the job\'s repos, and never as the machine', async () => {
        const env = await identityEnv([BOT], [repo('acme/api'), repo('acme/web')], repo('acme/api'), true);
        const token = env['GH_TOKEN'] ?? '';
        expect(token).toMatch(/^ghs_token_1_/);
        expect(login(env, 'https://github.com/acme/api.git')).toBe(token);
        // Another owner on github.com gets nothing: not the bot's token, and not the machine's.
        expect(login(env, 'https://github.com/stranger/x.git')).toBeNull();
        // Another host keeps the machine's own login.
        expect(login(env, 'https://gitlab.com/acme/api.git')).toBe('machine-token');
        expect(calls.find((c) => c.path.endsWith('/access_tokens'))?.body).toEqual({ repositories: ['api', 'web'] });
        expect(env).toMatchObject({ GIT_AUTHOR_NAME: 'acme-bot[bot]', GIT_COMMITTER_EMAIL: '99+acme-bot[bot]@users.noreply.github.com' });
        expect(maskEnvText(`x ${token} y`)).toBe('x *** y');
        const who = execFileSync('git', ['var', 'GIT_AUTHOR_IDENT'], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
        expect(who).toContain('acme-bot[bot] <99+acme-bot[bot]@users.noreply.github.com>');
        const ssh = execFileSync('git', ['ls-remote', '--get-url', 'git@github.com:acme/api.git'], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
        expect(ssh.trim()).toBe('https://github.com/acme/api.git');
    });

    it('uses one token per owner when a Task spans two', async () => {
        const env = await identityEnv([BOT], [repo('acme/api'), repo('other/lib')], repo('other/lib'), true);
        expect(login(env, 'https://github.com/acme/api.git')).toMatch(/^ghs_token_1_/);
        expect(login(env, 'https://github.com/other/lib.git')).toMatch(/^ghs_token_2_/);
        expect(env['GH_TOKEN']).toMatch(/^ghs_token_2_/);
    });

    it('uses the named gh login, whatever GH_TOKEN the machine has', async () => {
        vi.stubEnv('GH_TOKEN', 'gho_someone_else');
        const env = await identityEnv([ADA], [repo('ada/me', 'ada')], undefined, true);
        expect(login(env, 'https://github.com/ada/me.git')).toBe('gho_ada_token_1');
        expect(env).toMatchObject({ GH_TOKEN: 'gho_ada_token_1', GIT_AUTHOR_NAME: 'Ada L', GIT_AUTHOR_EMAIL: '7+ada@users.noreply.github.com' });
    });

    it('fails and says why; it never falls back to the machine\'s login', async () => {
        const run = (ids: IGitIdentity[], r = repo('acme/api')) => identityEnv(ids, [r], r, true);
        await expect(run([])).rejects.toThrow('Git identity "acme-bot" cannot be used: it is not set up on this runner.');
        await expect(run([{ ...BOT, folder: join(root, 'gone') }])).rejects.toThrow(`the folder ${join(root, 'gone')} does not exist on this runner`);
        await expect(run([{ name: 'acme-bot', type: 'gh', login: 'bob' }])).rejects.toThrow('gh on this runner is not logged in to github.com as bob');
        await expect(run([BOT], { url: 'https://github.acme.com/a/b', identity: 'acme-bot' })).rejects.toThrow('is not a github.com repo');
        answers['/repos/acme/new/installation'] = () => new Response('', { status: 404 });
        await expect(run([BOT], repo('acme/new'))).rejects.toThrow('the bot acme-bot is not installed on acme/new');
        answers['/repos/acme/new/installation'] = () => Response.json({ id: 5 });
        answers['/app/installations/5/access_tokens'] = () => new Response('', { status: 422 });
        await expect(run([BOT], repo('acme/new'))).rejects.toThrow('cannot access every one of acme/new');
        answers['/app'] = () => new Response('', { status: 401 });
        await expect(run([BOT], repo('acme/new'))).rejects.toThrow('GitHub answered 401 for /app');
    });

    it('explains a broken bot folder', async () => {
        const bad = join(root, 'bad');
        mkdirSync(bad);
        const add = () => checkIdentity({ folder: bad });
        await expect(add()).rejects.toThrow('app-config.json does not exist');
        writeFileSync(join(bad, 'app-config.json'), 'nope');
        await expect(add()).rejects.toThrow('must hold exactly one .pem key (found 0)');
        writeFileSync(join(bad, 'k.pem'), 'not a key');
        await expect(add()).rejects.toThrow('is not valid JSON');
        writeFileSync(join(bad, 'app-config.json'), '{}');
        await expect(add()).rejects.toThrow('has no numeric "id"');
        writeFileSync(join(bad, 'app-config.json'), '{"id": 1}');
        await expect(add()).rejects.toThrow('not a usable private key');
        await expect(checkIdentity({ folder: 'relative' })).rejects.toThrow('full path');
    });

    it('names a new identity after the bot or login, or as asked', async () => {
        expect(await checkIdentity({ folder })).toEqual(BOT);
        expect(await checkIdentity({ login: 'ada' }, 'personal')).toEqual({ name: 'personal', type: 'gh', login: 'ada' });
        await expect(checkIdentity({ login: 'ada' }, 'two words')).rejects.toThrow('not a valid name');
    });

    it('reuses a young token for git steps, but not once the folder is gone', async () => {
        const run = (ghToken: boolean) => identityEnv([BOT], [repo('acme/reuse')], undefined, ghToken);
        const first = await run(true);
        expect((await run(true))['GH_TOKEN']).toBe(first['GH_TOKEN']);
        // An AI job can run long: it gets a token with its whole hour left.
        expect((await run(false))['ATLAS_GIT_TOKEN_0']).not.toBe(first['GH_TOKEN']);
        renameSync(folder, `${folder}-moved`);
        try {
            await expect(run(true)).rejects.toThrow('does not exist on this runner');
        } finally {
            renameSync(`${folder}-moved`, folder);
        }
    });

    it('keeps git config the machine already passes through the environment', async () => {
        vi.stubEnv('GIT_CONFIG_COUNT', '1');
        vi.stubEnv('GIT_CONFIG_KEY_0', 'http.proxy');
        vi.stubEnv('GIT_CONFIG_VALUE_0', 'http://proxy:1');
        const env = await identityEnv([BOT], [repo('acme/api')], undefined, true);
        const proxy = execFileSync('git', ['config', '--get', 'http.proxy'], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
        expect(proxy.trim()).toBe('http://proxy:1');
        expect(login(env, 'https://github.com/acme/api.git')).toMatch(/^ghs_/);
    });

    describe('per job', () => {
        const seen = (type: Parameters<typeof withJobIdentity>[1], payload: unknown, ids = [BOT]) => withJobIdentity(ids, type, payload, async () => withJobEnv({}));

        it('covers every way a job names its repos, and only for that job', async () => {
            const r = { id: 'r1', ...repo('acme/api') };
            for (const [type, payload] of [
                ['checkout.prepare', { repos: [r] }],
                ['git.op', { repos: [r], repo_id: 'r1', op: 'push' }],
                ['command.run', { repos: [r], repo_id: 'r1' }],
                ['repo.op', { op: 'testOpen', repo: r }],
                ['local.rpc', { op: 'gh.prView', url: 'https://github.com/acme/api/pull/3', identity: 'acme-bot' }],
            ] as const) {
                expect((await seen(type, payload))['GH_TOKEN'], type).toMatch(/^ghs_/);
            }
            expect(withJobEnv({})['GH_TOKEN']).toBeUndefined();
        });

        it('gives an AI CLI git access but no GH_TOKEN, which Copilot would sign in with', async () => {
            const env = await seen('agent.run', { checkout: { repos: [repo('acme/api')] } });
            expect(env['GH_TOKEN']).toBeUndefined();
            expect(login(env as Record<string, string>, 'https://github.com/acme/api.git')).toMatch(/^ghs_/);
        });

        it('changes nothing without an identity, and cleans up even when it is gone', async () => {
            expect(await seen('checkout.prepare', { repos: [repo('acme/api', null)] })).toEqual({});
            expect(await seen('agent.run', { checkout: null })).toEqual({});
            expect(await seen('git.op', { op: 'cleanup', repos: [repo('acme/api')] }, [])).toEqual({});
            expect(calls).toEqual([]);
            await expect(seen('git.op', { op: 'push', repos: [repo('acme/api')] }, [])).rejects.toThrow('not set up on this runner');
        });
    });
});
