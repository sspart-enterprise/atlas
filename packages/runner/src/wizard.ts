// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import type { IRunnerCapabilities } from '@atlas/shared';
import { runnerDir, type IGitIdentity, type IRunnerConfig } from './config.js';
import type { IConfigureOptions } from './configure.js';
import { ENV_KEY_RE } from './env-file.js';

// `atlas-runner configure` with flags missing on a terminal: one question per
// line, then checks for what a runner needs (git identity, gh/glab logins, an
// AI CLI), each with its fix, then the unchanged device-code approval.

export interface IWizardFlags {
    url?: string | undefined;
    name?: string | undefined;
    workspace?: string | undefined;
    proxyPort?: number | undefined;
    gitIdentities?: IGitIdentity[] | undefined;
}

export interface IShResult {
    code: number;
    stdout: string;
}

export interface IWizardDeps {
    /** One question, one answer line (trimmed by the wizard). */
    ask: (question: string) => Promise<string>;
    log: (line: string) => void;
    /** Run a command: captured, fed `input` on stdin, or `interactive` on the user's terminal. */
    sh: (cmd: string, args: string[], opts?: { input?: string; interactive?: boolean }) => Promise<IShResult>;
    probe: () => Promise<IRunnerCapabilities>;
    configure: (opts: IConfigureOptions) => Promise<IRunnerConfig>;
    /** The same code path as `atlas-runner run`. */
    start: (name: string) => Promise<void>;
    /** Checks a git identity against GitHub. */
    identity: (input: { folder: string } | { login: string }) => Promise<IGitIdentity>;
    fetch?: typeof fetch;
}

const NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const AI_CLIS = ['claude', 'copilot', 'codex', 'gemini', 'opencode'] as const;
const AI_LOGIN: Record<(typeof AI_CLIS)[number], string> = {
    claude: 'run `claude auth login`',
    copilot: 'run `copilot`, then type /login',
    codex: 'run `codex login`',
    gemini: 'run `gemini` once',
    opencode: 'run `opencode auth login`',
};

export function defaultRunnerName(): string {
    return (hostname().split('.')[0] ?? '').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64) || 'runner';
}

function expandHome(path: string): string {
    return /^~($|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path;
}

export async function runWizard(flags: IWizardFlags, deps: IWizardDeps): Promise<IRunnerConfig> {
    const { log, sh } = deps;
    const doFetch = deps.fetch ?? fetch;
    const ask = async (q: string) => (await deps.ask(q)).trim();
    const yes = async (q: string) => /^(y|yes)?$/i.test(await ask(`${q} [Y/n] `));
    const ok = (line: string) => log(`✓ ${line}`);
    const bad = (line: string, fix: string) => log(`✗ ${line}\n    Fix: ${fix}`);

    // ── Questions ──
    let url = flags.url?.replace(/\/+$/, '');
    for (;;) {
        url ||= (await ask('Atlas server URL (for example https://atlas.acme.com): ')).replace(/\/+$/, '');
        if (!url) continue;
        try {
            const res = await doFetch(`${url}/api/health`, { signal: AbortSignal.timeout(10_000) });
            const body = (await res.json().catch(() => ({}))) as { service?: string };
            if (res.ok && body.service === 'atlas-api') break;
            log(`✗ ${url} answered, but it is not an Atlas server.`);
        } catch {
            log(`✗ Could not reach ${url}/api/health. Check the address (include http:// or https://).`);
        }
        url = '';
    }
    let name = flags.name;
    while (!name) {
        const def = defaultRunnerName();
        const answer = (await ask(`Runner name [${def}]: `)) || def;
        if (NAME_RE.test(answer)) name = answer;
        else log('✗ Letters, digits, dot, dash and underscore only (up to 64).');
    }
    const workspace = expandHome(flags.workspace ?? ((await ask('Workspace folder for clones and worktrees [~/atlas-work]: ')) || '~/atlas-work'));
    mkdirSync(workspace, { recursive: true });
    let proxyPort = flags.proxyPort;
    while (proxyPort === undefined) {
        // Blank keeps configure's own pick: this name's saved port, else the first free one from 4510.
        const answer = await ask('Local proxy port for the AI CLIs [4510]: ');
        if (!answer) break;
        const port = Number(answer);
        if (Number.isInteger(port) && port >= 0 && port < 65536) proxyPort = port;
        else log('✗ A port is a number from 0 to 65535.');
    }

    // ── Checks ──
    log('\nChecking this machine…');
    const caps = await deps.probe();
    if (!caps.git) bad('git not found.', 'install git (https://git-scm.com), then run configure again.');
    else {
        for (const key of ['user.name', 'user.email'] as const) {
            const current = (await sh('git', ['config', '--global', key])).stdout.trim();
            if (current) {
                ok(`git ${key}: ${current}`);
                continue;
            }
            bad(`git ${key} is not set.`, `git config --global ${key} "<value>"`);
            if (!(await yes(`Set git ${key} now?`))) continue;
            const value = await ask(`  ${key === 'user.name' ? 'Your name' : 'Your email'}: `);
            if (value && (await sh('git', ['config', '--global', key, value])).code === 0) ok(`git ${key}: ${value}`);
        }
    }

    // gh's fix from the Atlas GitHub connection needs the runner token, so it waits for the approval.
    let ghNeedsLogin = false;
    if (!caps.gh) bad('gh (GitHub CLI) not found; runs cannot open pull requests.', 'install it from https://cli.github.com, then run configure again.');
    else if (caps.logged_in.gh === false) {
        bad('gh is not logged in.', 'gh auth login (or use your Atlas GitHub connection once this runner is approved).');
        ghNeedsLogin = true;
    } else ok('gh is logged in.');
    if (caps.glab) {
        if (caps.logged_in.glab === false) {
            bad('glab is not logged in.', 'glab auth login');
            if (await yes('Run glab auth login now?')) await sh('glab', ['auth', 'login'], { interactive: true });
        } else ok('glab is logged in.');
    }

    const found = AI_CLIS.filter((c) => caps[c]);
    for (const cli of found) {
        const state = caps.logged_in[cli] === false ? `not logged in: ${AI_LOGIN[cli]}` : caps.logged_in[cli] ? 'logged in' : 'login not checked';
        ok(`${[cli, caps.versions[cli]].filter(Boolean).join(' ')} (${state})`);
    }
    if (found.length === 0) {
        bad('No AI CLI found (claude, copilot, codex, gemini or opencode).', 'install Claude Code (npm i -g @anthropic-ai/claude-code), then run `claude auth login`.');
    }

    // A bot folder is a path; anything else is a gh login.
    const gitIdentities = [...(flags.gitIdentities ?? [])];
    log('\nGitHub identities this machine may work as. In Atlas you choose one per project; keys stay here.');
    for (;;) {
        const answer = await ask("Add a bot's key folder or a gh login (blank to finish): ");
        if (!answer) break;
        try {
            const added = await deps.identity(/[\\/~]/.test(answer) ? { folder: resolve(expandHome(answer)) } : { login: answer });
            gitIdentities.push(added);
            ok(`Git identity ${added.name}`);
        } catch (err) {
            log(`✗ ${(err as Error).message}`);
        }
    }

    const vars: string[] = [];
    for (;;) {
        const line = await ask('Add a machine-only variable (KEY=VALUE, blank to finish): ');
        if (!line) break;
        const eq = line.indexOf('=');
        const key = eq === -1 ? '' : line.slice(0, eq).trim();
        if (!ENV_KEY_RE.test(key)) {
            log('✗ Use KEY=VALUE, where KEY is letters, digits and underscores and does not start with a digit.');
            continue;
        }
        vars.push(`${key}=${line.slice(eq + 1).trim()}`);
    }

    // ── Approval (the existing device-code flow) ──
    log('\nApprove this runner in your browser. For your own machine, approve it as yourself, not as a shared runner.');
    const config = await deps.configure({
        url,
        name,
        workspace,
        ...(proxyPort !== undefined ? { proxyPort } : {}),
        gitIdentities,
        log: (l) => log(l.startsWith('Open ') ? `\n    ${l}\n` : l),
    });

    if (vars.length) {
        const envPath = join(runnerDir(config.name), 'env');
        // configure created it at 0600; the mode only applies if it is somehow gone.
        appendFileSync(envPath, `${vars.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
        ok(`Saved ${vars.map((v) => v.slice(0, v.indexOf('='))).join(', ')} to ${envPath}`);
    }

    if (ghNeedsLogin) {
        let done = false;
        if (await yes('Log gh in with your Atlas GitHub connection?')) {
            const res = await doFetch(`${config.url}/api/runner/github-token`, { headers: { authorization: `Bearer ${config.token}` } });
            if (res.ok) {
                const { token, login } = (await res.json()) as { token: string; login: string | null };
                // The token goes on gh's stdin only: never argv, never the screen.
                done = (await sh('gh', ['auth', 'login', '--with-token'], { input: token })).code === 0;
                if (done) {
                    await sh('gh', ['auth', 'setup-git']);
                    ok(login ? `gh is logged in as ${login}.` : 'gh is logged in.');
                } else log('✗ gh refused the token.');
            } else if (res.status === 404) {
                log(`✗ You have not connected GitHub in Atlas. Connect it: ${config.url}/settings?tab=connections`);
            } else log(`✗ ${config.url} answered ${res.status} for your GitHub connection.`);
        }
        if (!done && (await yes('Run gh auth login now?'))) await sh('gh', ['auth', 'login'], { interactive: true });
    }

    const conns = await doFetch(`${config.url}/api/runner/connections`, { headers: { authorization: `Bearer ${config.token}` } })
        .then(async (r) => (r.ok ? ((await r.json()) as { atlassian: { connected: boolean; account_name: string | null } }) : null))
        .catch(() => null);
    if (conns?.atlassian.connected) ok(`Jira is connected${conns.atlassian.account_name ? ` as ${conns.atlassian.account_name}` : ''}.`);
    else if (conns) log(`✗ Jira is not connected. Connect it once in Atlas: ${config.url}/settings?tab=connections`);
    else log(`\nConnect Jira once in Atlas: ${config.url}/settings?tab=connections`);
    if (await yes('Start the runner now?')) await deps.start(config.name);
    return config;
}
