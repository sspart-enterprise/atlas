// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { IRunnerCapabilities } from '@atlas/shared';
import { runnerDir, type IRunnerConfig } from './config.js';
import type { IConfigureOptions } from './configure.js';
import { defaultRunnerName, runWizard, type IShResult, type IWizardDeps } from './wizard.js';

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-wizard-'));
beforeAll(() => {
    process.env['ATLAS_RUNNER_HOME'] = join(root, 'home');
});
afterAll(() => {
    delete process.env['ATLAS_RUNNER_HOME'];
    rmSync(root, { recursive: true, force: true });
});

const TOKEN = 'gho_never_printed_123';

function caps(over: Partial<IRunnerCapabilities>, loggedIn: Partial<IRunnerCapabilities['logged_in']> = {}): IRunnerCapabilities {
    return {
        git: true, gh: true, glab: false, claude: false, copilot: false, ollama: false, codex: false, gemini: false, opencode: false,
        versions: {}, logged_in: { gh: true, glab: null, claude: null, ...loggedIn }, simulated: true, arch: process.arch,
        tools: {}, env_keys: [], env_file: '', probed_at: '', git_identities: [], ...over,
    } as IRunnerCapabilities;
}

/** Scripted answers in order; every question and log line recorded. */
function harness(answers: string[], probe: IRunnerCapabilities, tokenStatus = 200, jira = true, identities: string[] = []) {
    const questions: string[] = [];
    const lines: string[] = [];
    const shCalls: Array<{ cmd: string; args: string[]; opts?: { input?: string; interactive?: boolean } }> = [];
    const configured: IConfigureOptions[] = [];
    const start = vi.fn(async () => undefined);
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const u = String(input);
        if (u.startsWith('http://down')) throw new Error('ECONNREFUSED');
        if (u.endsWith('/api/health')) return Response.json({ status: 'ok', service: u.includes('other') ? 'nginx' : 'atlas-api' });
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer atrn_x');
        if (u === 'http://atlas.test/api/runner/connections') {
            return Response.json({ atlassian: { connected: jira, account_name: jira ? 'Ada L' : null }, github: { connected: tokenStatus === 200, account_name: null } });
        }
        expect(u).toBe('http://atlas.test/api/runner/github-token');
        return tokenStatus === 200 ? Response.json({ token: TOKEN, login: 'ada' }) : new Response('{}', { status: tokenStatus });
    });
    const deps: IWizardDeps = {
        ask: async (q) => {
            if (q.startsWith("Add a bot's key folder")) return identities.shift() ?? '';
            questions.push(q);
            const a = answers.shift();
            if (a === undefined) throw new Error(`unexpected question: ${q}`);
            return a;
        },
        log: (l) => lines.push(l),
        sh: async (cmd, args, opts): Promise<IShResult> => {
            shCalls.push({ cmd, args, ...(opts ? { opts } : {}) });
            if (cmd === 'git' && args.length === 3) return args[2] === 'user.email' ? { code: 0, stdout: 'ada@acme.com\n' } : { code: 1, stdout: '' };
            return { code: 0, stdout: '' };
        },
        probe: async () => probe,
        configure: async (opts): Promise<IRunnerConfig> => {
            configured.push(opts);
            opts.log?.('Open http://atlas.test/runners/connect and enter code  ABCD-1234');
            const config = { url: opts.url, name: opts.name, runner_id: 'r1', token: 'atrn_x', workspace: opts.workspace, proxy_port: opts.proxyPort ?? 4510 };
            mkdirSync(runnerDir(config.name), { recursive: true });
            writeFileSync(join(runnerDir(config.name), 'env'), '# header\n', { mode: 0o600 });
            return config;
        },
        start,
        identity: async (i) => {
            if ('login' in i && i.login === 'nobody') throw new Error('gh is not logged in as nobody');
            return 'folder' in i ? { name: 'acme-bot', type: 'app', folder: i.folder } : { name: i.login, type: 'gh', login: i.login };
        },
        fetch: fetchFn as unknown as typeof fetch,
    };
    return { deps, questions, lines, shCalls, configured, start };
}

describe('interactive atlas-runner configure', () => {
    it('asks, checks and fixes, approves, saves variables and logs gh in from the Atlas connection', async () => {
        const ws = join(root, 'ws-a');
        const h = harness(
            ['http://down', 'http://other.test', 'http://atlas.test/', '', ws, '', 'y', 'Ada Lovelace', 'no equals', '1X=2', ' JAVA_HOME = /opt/jdk ', '', '', 'n'],
            caps({ claude: true, versions: { claude: '2.1.0 (Claude Code)' } }, { gh: false }),
        );
        const config = await runWizard({}, h.deps);

        expect(h.questions).toEqual([
            'Atlas server URL (for example https://atlas.acme.com): ',
            'Atlas server URL (for example https://atlas.acme.com): ',
            'Atlas server URL (for example https://atlas.acme.com): ',
            `Runner name [${defaultRunnerName()}]: `,
            'Workspace folder for clones and worktrees [~/atlas-work]: ',
            'Local proxy port for the AI CLIs [4510]: ',
            'Set git user.name now? [Y/n] ',
            '  Your name: ',
            'Add a machine-only variable (KEY=VALUE, blank to finish): ',
            'Add a machine-only variable (KEY=VALUE, blank to finish): ',
            'Add a machine-only variable (KEY=VALUE, blank to finish): ',
            'Add a machine-only variable (KEY=VALUE, blank to finish): ',
            'Log gh in with your Atlas GitHub connection? [Y/n] ',
            'Start the runner now? [Y/n] ',
        ]);
        expect(h.configured[0]).toMatchObject({ url: 'http://atlas.test', name: defaultRunnerName(), workspace: ws });
        expect(h.configured[0]).not.toHaveProperty('proxyPort');
        expect(statSync(ws).isDirectory()).toBe(true);

        const out = h.lines.join('\n');
        expect(out).toContain('✗ Could not reach http://down/api/health');
        expect(out).toContain('✗ http://other.test answered, but it is not an Atlas server.');
        expect(out).toContain('✗ git user.name is not set.');
        expect(out).toContain('✓ git user.name: Ada Lovelace');
        expect(out).toContain('✓ git user.email: ada@acme.com');
        expect(out).toContain('✓ claude 2.1.0 (Claude Code) (login not checked)');
        expect(out).toContain('\n    Open http://atlas.test/runners/connect and enter code  ABCD-1234\n');
        expect(out).toContain('approve it as yourself, not as a shared runner');
        expect(out).toContain('✓ gh is logged in as ada.');
        expect(out).toContain('✓ Jira is connected as Ada L.');
        expect(out).not.toContain(TOKEN);

        expect(h.shCalls).toContainEqual({ cmd: 'git', args: ['config', '--global', 'user.name', 'Ada Lovelace'] });
        expect(h.shCalls).toContainEqual({ cmd: 'gh', args: ['auth', 'login', '--with-token'], opts: { input: TOKEN } });
        expect(h.shCalls).toContainEqual({ cmd: 'gh', args: ['auth', 'setup-git'] });

        const env = join(runnerDir(config.name), 'env');
        expect(readFileSync(env, 'utf8')).toBe('# header\nJAVA_HOME=/opt/jdk\n');
        if (process.platform !== 'win32') expect(statSync(env).mode & 0o777).toBe(0o600);
        expect(h.start).not.toHaveBeenCalled();
    });

    it('with some flags: asks only the rest, points at Connections when GitHub is not connected, and starts', async () => {
        const h = harness(['', 'y', '', ''], caps({ git: false, glab: true }, { gh: false, glab: true }), 404, false);
        await runWizard({ url: 'http://atlas.test', name: 'desk', workspace: join(root, 'ws-b'), proxyPort: 0 }, h.deps);

        expect(h.questions).toEqual([
            'Add a machine-only variable (KEY=VALUE, blank to finish): ',
            'Log gh in with your Atlas GitHub connection? [Y/n] ',
            'Run gh auth login now? [Y/n] ',
            'Start the runner now? [Y/n] ',
        ]);
        const out = h.lines.join('\n');
        expect(out).toContain('✗ git not found.');
        expect(out).toContain('✓ glab is logged in.');
        expect(out).toContain('✗ No AI CLI found');
        expect(out).toContain('run `claude auth login`');
        expect(out).toContain('✗ You have not connected GitHub in Atlas. Connect it: http://atlas.test/settings?tab=connections');
        expect(out).toContain('✗ Jira is not connected. Connect it once in Atlas: http://atlas.test/settings?tab=connections');
        expect(h.configured[0]).toMatchObject({ name: 'desk', proxyPort: 0 });
        expect(h.shCalls).toEqual([{ cmd: 'gh', args: ['auth', 'login'], opts: { interactive: true } }]);
        expect(h.start).toHaveBeenCalledWith('desk');
    });

    it('adds bots and gh logins, and asks again after one that does not work', async () => {
        const h = harness(['', 'n'], caps({ git: false }), 200, true, ['nobody', '~/bots/acme', 'ada', '']);
        await runWizard({ url: 'http://atlas.test', name: 'desk', workspace: join(root, 'ws-id'), proxyPort: 0 }, h.deps);
        expect(h.lines).toContain('✗ gh is not logged in as nobody');
        expect(h.configured[0]?.gitIdentities).toEqual([
            { name: 'acme-bot', type: 'app', folder: join(homedir(), 'bots', 'acme') },
            { name: 'ada', type: 'gh', login: 'ada' },
        ]);
    });
});

describe('interactive configure: the less common answers', () => {
    /** Deps with scripted answers, a scripted `sh` and a scripted `fetch`. */
    function deps(answers: string[], probe: IRunnerCapabilities, sh: IWizardDeps['sh'], fetchFn: (url: string) => Promise<Response>) {
        const questions: string[] = [];
        const lines: string[] = [];
        const configured: IConfigureOptions[] = [];
        const start = vi.fn(async () => undefined);
        const d: IWizardDeps = {
            ask: async (q) => {
                if (q.startsWith("Add a bot's key folder")) return '';
                questions.push(q);
                const a = answers.shift();
                if (a === undefined) throw new Error(`unexpected question: ${q}`);
                return a;
            },
            log: (l) => lines.push(l),
            sh,
            probe: async () => probe,
            configure: async (opts) => {
                configured.push(opts);
                opts.log?.('Waiting for approval…');
                return { url: opts.url, name: opts.name, runner_id: 'r2', token: 'atrn_y', workspace: opts.workspace, proxy_port: opts.proxyPort ?? 4510 };
            },
            start,
            identity: async () => {
                throw new Error('not asked');
            },
            fetch: (async (input: string | URL | Request) => fetchFn(String(input))) as typeof fetch,
        };
        return { d, questions, lines, configured, start };
    }
    const health = (u: string) => (u.endsWith('/api/health') ? Response.json({ service: 'atlas-api' }) : null);

    it('takes an answer that is not JSON as not an Atlas server', async () => {
        const h = deps(
            ['http://html.test', 'http://atlas.test', '', 'n'],
            caps({ gh: false }),
            vi.fn(async (): Promise<IShResult> => ({ code: 0, stdout: 'set' })),
            async (u) => (u.startsWith('http://html.test') ? new Response('<html>', { status: 200 }) : (health(u) ?? Response.json({ atlassian: { connected: false, account_name: null } }))),
        );
        await runWizard({ name: 'desk', workspace: join(root, 'ws-f'), proxyPort: 4513 }, h.d);
        expect(h.lines).toContain('✗ http://html.test answered, but it is not an Atlas server.');
        expect(h.configured[0]).toMatchObject({ url: 'http://atlas.test' });
    });

    it('re-asks a blank URL, a bad name and a bad port; a declined git fix; glab and AI CLI logins; a gh that refuses the token', async () => {
        // `homedir()` reads USERPROFILE on Windows.
        const homeVar = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
        const home = process.env[homeVar];
        process.env[homeVar] = join(root, 'tilde-home');
        try {
            const sh = vi.fn(async (cmd: string, args: string[]): Promise<IShResult> => {
                // Neither identity is set; setting user.email fails; gh refuses the token.
                if (cmd === 'git' && args.length === 3) return { code: 0, stdout: '' };
                if (cmd === 'git') return { code: 1, stdout: '' };
                if (cmd === 'gh' && args.includes('--with-token')) return { code: 1, stdout: '' };
                return { code: 0, stdout: '' };
            });
            const h = deps(
                ['', 'http://atlas.test', 'bad name!', 'desk', '~/ws-c', 'port', '70000', '4600', 'n', 'y', 'me@acme.com', 'y', '', 'y', 'n', ''],
                caps(
                    { glab: true, claude: true, codex: true, gemini: true, versions: { codex: '0.9' } },
                    { gh: false, glab: false, claude: false, codex: true },
                ),
                sh,
                async (u) => health(u) ?? (u.endsWith('/github-token') ? Response.json({ token: TOKEN, login: null }) : Response.json({ atlassian: { connected: true, account_name: null } })),
            );
            await runWizard({}, h.d);

            expect(h.configured[0]).toMatchObject({ name: 'desk', proxyPort: 4600, workspace: join(root, 'tilde-home', 'ws-c') });
            expect(statSync(join(root, 'tilde-home', 'ws-c')).isDirectory()).toBe(true);
            const out = h.lines.join('\n');
            expect(out).toContain('✗ Letters, digits, dot, dash and underscore only (up to 64).');
            expect(out.match(/A port is a number from 0 to 65535/g)).toHaveLength(2);
            expect(out).toContain('✗ git user.name is not set.');
            expect(out).not.toContain('✓ git user.email');
            expect(out).toContain('✗ glab is not logged in.');
            expect(out).toContain('✓ claude (not logged in: run `claude auth login`)');
            expect(out).toContain('✓ codex 0.9 (logged in)');
            expect(out).toContain('✓ gemini (login not checked)');
            expect(out).toContain('Waiting for approval…');
            expect(out).toContain('✗ gh refused the token.');
            expect(out).toContain('✓ Jira is connected.');
            expect(out).not.toContain(TOKEN);
            expect(sh).toHaveBeenCalledWith('glab', ['auth', 'login'], { interactive: true });
            expect(sh).toHaveBeenCalledWith('git', ['config', '--global', 'user.email', 'me@acme.com']);
            expect(sh).not.toHaveBeenCalledWith('gh', ['auth', 'setup-git']);
            // Declined the fallback `gh auth login`: started straight away.
            expect(h.start).toHaveBeenCalledWith('desk');
        } finally {
            process.env[homeVar] = home;
        }
    });

    it('with gh missing and its token refused by the server: says so, and points at Jira when the connections call fails', async () => {
        const sh = vi.fn(async (): Promise<IShResult> => ({ code: 0, stdout: 'Set\n' }));
        const h = deps(
            ['', 'n'],
            caps({ gh: false }),
            sh,
            async (u) => health(u) ?? Promise.reject(new Error('ECONNRESET')),
        );
        await runWizard({ url: 'http://atlas.test/', name: 'desk', workspace: join(root, 'ws-d'), proxyPort: 4511 }, h.d);
        const out = h.lines.join('\n');
        expect(out).toContain('✗ gh (GitHub CLI) not found; runs cannot open pull requests.');
        expect(out).toContain('\nConnect Jira once in Atlas: http://atlas.test/settings?tab=connections');
        expect(h.questions).toEqual(['Add a machine-only variable (KEY=VALUE, blank to finish): ', 'Start the runner now? [Y/n] ']);
        expect(h.start).not.toHaveBeenCalled();
    });

    it('a server error for the GitHub token is reported with its status, and a failed connections answer reads as not connected', async () => {
        const sh = vi.fn(async (): Promise<IShResult> => ({ code: 0, stdout: 'x' }));
        const h = deps(
            ['', 'y', 'n', 'n'],
            caps({}, { gh: false }),
            sh,
            async (u) => health(u) ?? (u.endsWith('/github-token') ? new Response('{}', { status: 500 }) : new Response('{}', { status: 502 })),
        );
        await runWizard({ url: 'http://atlas.test', name: 'desk', workspace: join(root, 'ws-e'), proxyPort: 4512 }, h.d);
        const out = h.lines.join('\n');
        expect(out).toContain('✗ http://atlas.test answered 500 for your GitHub connection.');
        expect(out).toContain('\nConnect Jira once in Atlas: http://atlas.test/settings?tab=connections');
    });
});
