// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// failure-hints.ts is pure: every rule, the per-viewer variants (F16, F17) and the login lines it
// shares with step-error-retry. The failure texts are the CLIs' and git hosts' own wording, as cited
// in the rules (inline here rather than fixture files).
import { describe, expect, it } from 'vitest';
import type { IFailureHint, IRunnerCapabilities } from '@atlas/shared';
import { SIMULATED_CAPS } from '../../tests/_fake-runner.js';
import { CLI_FIX_COMMANDS, CLI_LOGIN_PATTERNS, RUNNER_WAIT, failureHint, hintForOthers, runForViewer, type IHintContext } from './failure-hints.js';
import { RUNNER_WAIT as EXEC_RUNNER_WAIT } from './runner-exec.js';
import { isRetryableStepError } from './step-error-retry.js';

const NOW = new Date('2026-11-12T12:00:00Z');
const ctx = (over: Partial<IHintContext> = {}): IHintContext => ({
    now: NOW,
    viewerOrgAdmin: false,
    admins: [],
    runners: [],
    credential: null,
    provider: null,
    host: null,
    projectId: null,
    workflowId: null,
    ...over,
});
const laptop = (over: Partial<IHintContext['runners'][number]> = {}) => ({
    id: 'r1',
    name: 'laptop',
    online: false,
    last_seen_at: '2026-11-12T09:00:00Z',
    capabilities: null as IRunnerCapabilities | null,
    ...over,
});
const MY_RUNNERS = { label: 'My runners', href: '/runners' };
const OPEN_LAPTOP = { label: 'Open laptop', href: '/runners/r1' };
const ADMIN_CREDENTIALS = { label: 'Service credentials', href: '/admin/credentials' };
const hint = (kind: IFailureHint['kind'], message: string, fix: string, command: string | null = null, link: IFailureHint['link'] = null): IFailureHint => ({ kind, message, fix, command, link });

describe('RUNNER_WAIT', () => {
    it('is the one runner-exec re-exports, with the tool reason', () => {
        expect(EXEC_RUNNER_WAIT).toBe(RUNNER_WAIT);
        expect(RUNNER_WAIT.tool('x')).toBe('missing tool x');
        expect(RUNNER_WAIT.labels(['gpu', 'arm'])).toBe('no runner labelled gpu, arm');
    });
});

describe('failureHint: runners', () => {
    it('names an offline runner, when it was last seen, the start command and My runners', () => {
        expect(failureHint('Runner laptop is offline. Start `atlas-runner run --name laptop` on its machine.', ctx({ runners: [laptop()] }))).toEqual(
            hint('runner_offline', 'Runner laptop is offline (last seen 3 h ago)', 'Start it on its machine.', 'atlas-runner run --name laptop', MY_RUNNERS),
        );
    });

    it.each([
        ['2026-11-12T11:55:00Z', '5 min ago'],
        ['2026-11-10T11:00:00Z', '2 d ago'],
        ['2026-11-12T12:30:00Z', '0 min ago'],
        [null, 'never'],
    ])('says a runner last seen at %s was seen %s', (seen, said) => {
        expect(failureHint('Runner laptop is offline', ctx({ runners: [laptop({ last_seen_at: seen })] }))?.message).toBe(`Runner laptop is offline (last seen ${said})`);
    });

    it('no runner online: none when the owner has no runner, offline naming the first one otherwise', () => {
        expect(failureHint(RUNNER_WAIT.none, ctx())).toEqual(hint('runner_none', 'You have no runner yet', 'Install one on the machine that should do the work, then start it.', null, { label: 'Add a runner', href: '/runners' }));
        expect(failureHint('No runner online. Start one…', ctx({ runners: [laptop()] }))).toMatchObject({ kind: 'runner_offline', command: 'atlas-runner run --name laptop' });
    });

    it('a park waiting on a runner, or a lost step, reads as that runner offline', () => {
        expect(failureHint('Waiting for runner desk: it is offline', ctx({ runners: [laptop()] }))).toMatchObject({ kind: 'runner_offline', message: 'Runner desk is offline (last seen never)', command: 'atlas-runner run --name desk' });
        expect(failureHint('The runner went offline during the step', ctx({ runners: [laptop()] }))).toMatchObject({ kind: 'runner_offline', command: 'atlas-runner run --name laptop' });
        expect(failureHint('The runner went offline during the step', ctx())?.kind).toBe('runner_none');
    });

    it('missing CLI: the install line, and ollama reads as Claude Code', () => {
        expect(failureHint(RUNNER_WAIT.cli('ollama'), ctx())).toEqual(
            hint('cli_missing', 'Your runner has no Claude Code', "Install it on that machine, then press Re-check on the runner's page.", 'npm i -g @anthropic-ai/claude-code', MY_RUNNERS),
        );
        expect(failureHint(RUNNER_WAIT.cli('gemini'), ctx({ runners: [laptop()] }))).toMatchObject({ message: 'Runner laptop has no Gemini CLI', command: 'npm i -g @google/gemini-cli', link: OPEN_LAPTOP });
        expect(failureHint(RUNNER_WAIT.cli('opencode'), ctx({ runners: [laptop()] }))).toMatchObject({ message: 'Runner laptop has no OpenCode', command: 'npm i -g opencode-ai', link: OPEN_LAPTOP });
        expect(failureHint(RUNNER_WAIT.cli('codex'), ctx({ ownerless: true }))).toMatchObject({ message: 'Shared runners have no OpenAI Codex', link: { label: 'Runners', href: '/admin/runners' } });
    });

    it("the runner's ENOENT marker on an agent step is cli_missing for that binary", () => {
        expect(failureHint('[ERROR] [error-kind:cli_not_installed:{"binary":"codex"}] Failed to spawn codex', ctx())).toMatchObject({ kind: 'cli_missing', command: 'npm i -g @openai/codex' });
    });

    it('gh and glab waits get their login commands', () => {
        expect(failureHint(RUNNER_WAIT.gh, ctx())).toEqual(
            hint('cli_not_logged_in', 'Your runner: GitHub CLI is not logged in', "On that machine, run the command below and finish the login, then press Re-check on the runner's page.", 'gh auth login', MY_RUNNERS),
        );
        expect(failureHint(RUNNER_WAIT.glab, ctx({ runners: [laptop()] }))).toMatchObject({ message: 'Runner laptop: GitLab CLI is not logged in', command: 'glab auth login', link: OPEN_LAPTOP });
    });

    it('missing tool names the env file when the runner reported one', () => {
        const caps = { ...SIMULATED_CAPS, env_file: '/home/u/.config/atlas-runner/env' };
        expect(failureHint(RUNNER_WAIT.tool('java'), ctx({ runners: [laptop({ capabilities: caps })] }))).toEqual(
            hint('tool_missing', 'Runner laptop has no java', "Install java there, or put its folder on PATH in the runner's env file (/home/u/.config/atlas-runner/env), then press Re-check.", null, OPEN_LAPTOP),
        );
        expect(failureHint(RUNNER_WAIT.tool('java'), ctx())?.fix).toBe("Install java there, or put its folder on PATH in the runner's env file, then press Re-check.");
        expect(failureHint(RUNNER_WAIT.tool('java'), ctx({ ownerless: true }))?.message).toBe('Shared runners have no java');
    });

    it('labels: yours, or no shared runner for an ownerless Task', () => {
        expect(failureHint(RUNNER_WAIT.labels(['gpu', 'arm']), ctx())).toEqual(
            hint('runner_labels', 'No runner of yours has the label gpu, arm', "Add the label on your runner's page, or remove it from the workflow.", null, MY_RUNNERS),
        );
        expect(failureHint(RUNNER_WAIT.labels(['gpu']), ctx({ ownerless: true }))?.message).toBe('No shared runner has the label gpu');
    });
});

describe('failureHint: budget and setup', () => {
    it('an admin gets the Budgets link; a member the admin names and no link', () => {
        const reason = 'Over budget: project Atlas spent $120 of $100 this month';
        expect(failureHint(reason, ctx({ viewerOrgAdmin: true }))).toEqual(
            hint('budget_blocked', reason, 'Raise or remove the budget in Admin → Budgets. Queued work starts as soon as spend is under it.', null, { label: 'Budgets', href: '/admin/budgets' }),
        );
        expect(failureHint(reason, ctx({ admins: ['Ann', 'Bob'] }))).toEqual(hint('budget_blocked', reason, 'Ask an org admin (Ann, Bob) to raise it, or wait for next month.'));
        expect(failureHint(reason, ctx())?.fix).toBe('Ask an org admin to raise it, or wait for next month.');
    });

    it('the message is the first line of the reason, capped at 200', () => {
        const h = failureHint(`Over budget: ${'x'.repeat(300)}\nsecond line`, ctx());
        expect(h?.message).toHaveLength(200);
        expect(h?.message).not.toContain('second');
    });

    it('a failed setup script links the Setup tab when the project is known', () => {
        expect(failureHint('Project setup script failed (exit 1)', ctx({ projectId: 'p1', runners: [laptop()] }))).toEqual(
            hint('setup_failed', "The project's setup script failed on laptop", 'Open the project\'s Setup tab and press "Test on my runner" to see its output on your machine.', null, { label: 'Setup tab', href: '/projects/p1?tab=setup' }),
        );
        expect(failureHint('Project setup script failed', ctx())).toMatchObject({ message: "The project's setup script failed on the runner", link: null });
    });
});

describe('failureHint: git hosts', () => {
    const sso = "remote: The 'acme' organization has enabled or enforced SAML SSO. To access this repository, you must re-authorize the OAuth Application";

    it('SSO with a credential: authorise the token; the admin link only for admins', () => {
        const c = { credential: { id: 'c1', name: 'bot' }, provider: 'github' as const };
        expect(failureHint(sso, ctx({ ...c, viewerOrgAdmin: true }))).toEqual(
            hint('credential_sso', 'GitHub needs credential "bot" authorised for single sign-on', "On GitHub, open the token's settings, choose Configure SSO and authorise your organisation. Then reply to continue.", null, ADMIN_CREDENTIALS),
        );
        expect(failureHint(sso, ctx(c))?.link).toBeNull();
    });

    it("SSO on the runner's own login: gh auth refresh for the repo's host, github.com by default", () => {
        expect(failureHint(sso, ctx({ provider: 'github', host: 'ghe.acme.com', runners: [laptop()] }))).toEqual(
            hint('credential_sso', "GitHub needs the runner's git login authorised for single sign-on", 'On laptop, run the command below and approve the SSO prompt.', 'gh auth refresh -h ghe.acme.com'),
        );
        expect(failureHint('gh: re-authorize the token', ctx())?.command).toBe('gh auth refresh -h github.com');
    });

    it('a GitHub App that cannot mint a token: 401 is a bad key, 404 a missing install', () => {
        const h401 = failureHint('[github-app-tokens] POST https://api.github.com/app/installations/1/access_tokens -> 401', ctx({ credential: { id: 'c1', name: 'app' }, viewerOrgAdmin: true }));
        expect(h401).toEqual(hint('github_app', 'GitHub App credential "app" could not get a token (HTTP 401)', 'The app ID or private key is wrong. Update the credential.', null, ADMIN_CREDENTIALS));
        const h404 = failureHint('[github-app-tokens] GET https://api.github.com/repos/a/b/installation -> 404', ctx());
        expect(h404).toEqual(hint('github_app', 'The GitHub App credential could not get a token (HTTP 404)', "The app is not installed on this repository's owner. Install it on GitHub, then reply to continue."));
    });

    it('a rejected credential: sign in again, renew it (admin), or ask an admin (member)', () => {
        const t = "fatal: Authentication failed for 'https://github.com/a/b.git/'";
        // Before the AI CLI logins: "authentication failed" is also a Claude Code line.
        expect(failureHint(t, ctx({ provider: 'github', runners: [laptop()] }))).toEqual(
            hint('credential_rejected', "GitHub rejected the runner's git login", 'On laptop, sign in to GitHub again (gh auth login, glab auth login, or your git credential helper).'),
        );
        const c = { credential: { id: 'c1', name: 'bot' }, provider: 'gitlab' as const };
        expect(failureHint('remote: HTTP Basic: Access denied', ctx({ ...c, viewerOrgAdmin: true }))).toEqual(
            hint('credential_rejected', 'GitLab rejected credential "bot"', 'Renew the token and save it in Admin → Service credentials.', null, ADMIN_CREDENTIALS),
        );
        expect(failureHint('Bad credentials', ctx({ ...c, admins: ['Ann'] }))).toEqual(hint('credential_rejected', 'GitLab rejected credential "bot"', 'Ask an org admin (Ann) to renew credential "bot".'));
    });

    it('GH006 with "protected branch hook declined" is push_protected, not push_hook', () => {
        const t = 'remote: error: GH006: Protected branch update failed for refs/heads/main.\n ! [remote rejected] main -> main (protected branch hook declined)';
        expect(failureHint(t, ctx({ provider: 'github', workflowId: 'w1' }))).toEqual(
            hint(
                'push_protected',
                'GitHub refused the push: the branch is protected',
                'Let the workflow open a pull request instead (turn off "Push to the default branch"), or ask a repository admin to let the runner\'s git login push there.',
                null,
                { label: 'Open the workflow', href: '/workflows/w1' },
            ),
        );
        expect(failureHint('You are not allowed to push code to protected branches on this project.', ctx())?.link).toBeNull();
    });

    it('a server hook refusal; a generic host reads "Your git host"', () => {
        expect(failureHint(' ! [remote rejected] main -> main (pre-receive hook declined)', ctx({ provider: 'generic' }))).toEqual(
            hint(
                'push_hook',
                "Your git host's server hook refused the push",
                "The hook's own message is in the log above (often a commit-message rule, a file-size limit or a secret scanner). Fix it on the Task's branch, then reply to continue.",
            ),
        );
    });

    it.each([
        ['github', "Give the runner's git login write access (repository Settings → Collaborators and teams), or use a credential that has it."],
        ['gitlab', "Give the runner's git login at least the Developer role on the project."],
        ['bitbucket', "Give the runner's git login Write permission (Repository settings → Repository permissions)."],
        ['bitbucket_dc', "Give the runner's git login the Repository write permission."],
        ['generic', "Give the runner's git login write access on your git host."],
        [null, "Give the runner's git login write access on your git host."],
    ] as const)('push_forbidden on %s', (provider, fix) => {
        expect(failureHint('remote: Permission to a/b.git denied to bot.', ctx({ provider }))).toEqual(hint('push_forbidden', "The runner's git login cannot write to this repository", fix));
    });

    it('push_forbidden names the credential', () => {
        expect(failureHint('The requested URL returned error: 403', ctx({ credential: { id: 'c1', name: 'bot' }, provider: 'github' }))?.message).toBe('Credential "bot" cannot write to this repository');
    });

    it('push_behind', () => {
        expect(failureHint(' ! [rejected] main -> main (non-fast-forward)', ctx())).toEqual(
            hint('push_behind', 'Someone pushed to the branch while Atlas worked, and the automatic rebase failed', 'Resolve the conflict on the branch (open a terminal on the Task), push, then reply to continue.'),
        );
    });
});

describe('failureHint: AI CLI logins', () => {
    it('CLI_LOGIN_PATTERNS is the seven login lines step-error-retry treats as permanent', () => {
        expect(CLI_LOGIN_PATTERNS).toHaveLength(7);
    });

    it.each([
        ['Invalid API key · Please run /login', 'claude auth login'],
        ['Please run /login', 'claude auth login'],
        ['Not logged in', 'claude auth login'],
        ['{"type":"error","error":{"type":"authentication_error"}}', 'claude auth login'],
        ['Error: No authentication information found.', 'copilot then /login'],
        ['OAuth token has expired', 'claude auth login'],
        ['unexpected status 401 Unauthorized', 'codex login'],
    ])('%s → %s, and is never retried', (text, command) => {
        expect(failureHint(text, ctx())).toMatchObject({ kind: 'cli_not_logged_in', command });
        expect(isRetryableStepError(text)).toBe(false);
    });

    it('every pattern maps to its own CLI login command', () => {
        for (const p of CLI_LOGIN_PATTERNS) expect(['claude auth login', 'codex login', 'copilot then /login']).toContain(CLI_FIX_COMMANDS[p.cli].login);
    });

    it('Gemini exit 41 ("Please set an Auth method") is a gemini login hint, and still retried', () => {
        const t = '[ERROR] CLI exited with code 41\n\nPlease set an Auth method in your /home/u/.gemini/settings.json or specify one of the following environment variables';
        expect(failureHint(t, ctx({ runners: [laptop()] }))).toEqual(
            hint('cli_not_logged_in', 'Runner laptop: Gemini CLI is not logged in', "On that machine, run the command below and finish the login, then press Re-check on the runner's page.", 'gemini', OPEN_LAPTOP),
        );
        expect(isRetryableStepError(t)).toBe(true);
    });
});

describe('failureHint: what it never does', () => {
    it('returns null for text no rule knows', () => {
        expect(failureHint('The agent wrote a poem', ctx())).toBeNull();
    });

    it.each([
        'Runner laptop is offline',
        'Waiting for runner laptop: offline',
        RUNNER_WAIT.cli('codex'),
        RUNNER_WAIT.tool('java'),
        RUNNER_WAIT.labels(['gpu']),
        'Over budget: project A',
        'Project setup script failed',
        'enabled or enforced SAML SSO',
        '[github-app-tokens] POST https://x -> 401',
        "fatal: Authentication failed for 'https://x'",
        'GH006',
        '[remote rejected] main (pre-receive hook declined)',
        'Permission to a/b denied',
        'non-fast-forward',
        'Not logged in',
        'Please set an Auth method',
    ])('never echoes evidence beyond its fixed captures: %s', (line) => {
        const h = failureHint(`${line}\nSECRET=abcdefgh123`, ctx({ runners: [laptop()], projectId: 'p1', credential: { id: 'c', name: 'bot' }, admins: ['Ann'] }));
        expect(h).not.toBeNull();
        expect(JSON.stringify(h)).not.toContain('abcdefgh123');
    });
});

describe('runForViewer (F17)', () => {
    const withAdmin = hint('credential_rejected', 'm', 'f', null, ADMIN_CREDENTIALS);
    const withRunner = hint('cli_missing', 'm', 'f', 'c', OPEN_LAPTOP);

    it('an org admin gets the run as it is', () => {
        const run = { park_hint: withAdmin };
        expect(runForViewer(run, true)).toBe(run);
    });

    it('anyone else loses /admin links, on the run and its children; other links stay', () => {
        const out = runForViewer({ id: 'x', park_hint: withAdmin, children: [{ park_hint: withAdmin }, { park_hint: withRunner }, { park_hint: null }] }, false);
        expect(out.park_hint).toEqual({ ...withAdmin, link: null });
        expect(out.children?.map((c) => c.park_hint?.link ?? null)).toEqual([null, OPEN_LAPTOP, null]);
        expect(runForViewer({ park_hint: null }, false)).toEqual({ park_hint: null });
        expect('children' in runForViewer({ park_hint: withRunner }, false)).toBe(false);
    });
});

describe('hintForOthers (F16, reviews M3, M6)', () => {
    const own = ctx({ runners: [laptop()], projectId: 'p1' });
    const of = (text: string, c: IHintContext = own) => failureHint(text, c) as IFailureHint;

    it.each([
        [RUNNER_WAIT.none, ctx(), 'Ann has no runner yet', 'They need to add one.', 'No shared runner is set up', 'An org admin needs to add one.'],
        ['Runner laptop is offline', own, "Waiting for Ann's runner", 'They need to start it.', 'Waiting for a shared runner', 'An org admin needs to start it.'],
        [RUNNER_WAIT.cli('codex'), own, "Ann's runner has no OpenAI Codex", 'They need to install it on that machine.', 'A shared runner has no OpenAI Codex', 'An org admin needs to install it on that machine.'],
        [
            RUNNER_WAIT.tool('java'),
            own,
            "Ann's runner has no java",
            "They need to install it on that machine or put it on PATH in the runner's env file.",
            'A shared runner has no java',
            "An org admin needs to install it on that machine or put it on PATH in the runner's env file.",
        ],
        ['Not logged in', own, "Ann's runner: Claude Code is not logged in", 'They need to log in on that machine.', 'A shared runner: Claude Code is not logged in', 'An org admin needs to log in on that machine.'],
        [
            RUNNER_WAIT.labels(['gpu']),
            own,
            "No runner of Ann's has the label gpu",
            'They need to add the label on a runner, or remove it from the workflow.',
            'No shared runner has the label gpu',
            'An org admin needs to add the label on a runner, or remove it from the workflow.',
        ],
        [
            "fatal: Authentication failed for 'x'",
            own,
            "Your git host rejected the runner's git login",
            'They need to sign in to the git host again on that runner.',
            "Your git host rejected the runner's git login",
            'An org admin needs to sign in to the git host again on that runner.',
        ],
        [
            'SAML SSO',
            own,
            "Your git host needs the runner's git login authorised for single sign-on",
            'They need to sign in to the git host again on that runner.',
            "Your git host needs the runner's git login authorised for single sign-on",
            'An org admin needs to sign in to the git host again on that runner.',
        ],
    ])('%s: no runner name, no /runners link, no command', (text, c, msgAnn, fixAnn, msgNone, fixNone) => {
        const h = of(text, c);
        expect(hintForOthers(h, 'Ann')).toEqual({ kind: h.kind, message: msgAnn, fix: fixAnn, command: null, link: null });
        expect(hintForOthers(h, null)).toEqual({ kind: h.kind, message: msgNone, fix: fixNone, command: null, link: null });
    });

    it('an ownerless "Shared runners have" hint reads "A shared runner has"', () => {
        const shared = of(RUNNER_WAIT.tool('java'), ctx({ ownerless: true }));
        expect(shared.message).toBe('Shared runners have no java');
        expect(hintForOthers(shared, null).message).toBe('A shared runner has no java');
        expect(hintForOthers(of(RUNNER_WAIT.cli('codex'), ctx({ ownerless: true })), null).message).toBe('A shared runner has no OpenAI Codex');
    });

    it("setup_failed keeps its fix and the Setup tab link, naming the owner's runner", () => {
        const h = of('Project setup script failed', own);
        expect(hintForOthers(h, 'Ann')).toEqual({ ...h, message: "The project's setup script failed on Ann's runner", command: null });
        expect(hintForOthers(h, null).message).toBe("The project's setup script failed on a shared runner");
    });

    it('credential hints with a credential, and every other kind, come back unchanged', () => {
        const cred = of('Bad credentials', ctx({ credential: { id: 'c', name: 'bot' } }));
        expect(hintForOthers(cred, 'Ann')).toBe(cred);
        const sso = of('SAML SSO', ctx({ credential: { id: 'c', name: 'bot' } }));
        expect(hintForOthers(sso, 'Ann')).toBe(sso);
        const behind = of('non-fast-forward');
        expect(hintForOthers(behind, 'Ann')).toBe(behind);
    });
});
