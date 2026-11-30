import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
        tools: {}, env_keys: [], env_file: '', probed_at: '', ...over,
    } as IRunnerCapabilities;
}

/** Scripted answers in order; every question and log line recorded. */
function harness(answers: string[], probe: IRunnerCapabilities, tokenStatus = 200, jira = true) {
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
        expect(out).toContain('run `claude`, then type /login');
        expect(out).toContain('✗ You have not connected GitHub in Atlas. Connect it: http://atlas.test/settings?tab=connections');
        expect(out).toContain('✗ Jira is not connected. Connect it once in Atlas: http://atlas.test/settings?tab=connections');
        expect(h.configured[0]).toMatchObject({ name: 'desk', proxyPort: 0 });
        expect(h.shCalls).toEqual([{ cmd: 'gh', args: ['auth', 'login'], opts: { interactive: true } }]);
        expect(h.start).toHaveBeenCalledWith('desk');
    });
});
