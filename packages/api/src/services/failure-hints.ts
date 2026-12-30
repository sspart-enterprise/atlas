// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Failure hints (ADR 0049): one pure module that turns a park reason or a dispatch wait reason
// into the fix that clears it. No DB imports (the loader is `failure-hint-context.ts`). The wait
// reasons live here so a hint can match its own constants; `runner-exec.ts` re-exports
// `RUNNER_WAIT` for its existing importers.
//
// Hint text is built from fixed strings and short, fixed captures only (a runner name, a tool,
// a label, an HTTP status): it never echoes command output, so an env-file value or a secret in
// the evidence cannot reach a comment or a notification through it.
//
// ponytail: substring heuristics over free-form CLI and git output. Agent output that merely
// quotes one of these phrases gets a wrong hint (the park itself is unchanged). Give the runner a
// typed error kind per failure if the guesses misfire.

import { CLI_LABEL, GIT_PROVIDER_LABELS, type GitProviderId, type IFailureHint, type IRunnerCapabilities } from '@atlas/shared';

/** Why a Task cannot start on any runner open to it right now (the Queue shows it). */
export const RUNNER_WAIT = {
    none: 'no runner online',
    busy: 'all runners busy (max_parallel_jobs)',
    gh: 'GitHub CLI not logged in',
    glab: 'GitLab CLI not logged in',
    cli: (name: string) => `missing CLI ${name}`,
    labels: (missing: string[]) => `no runner labelled ${missing.join(', ')}`,
    tool: (name: string) => `missing tool ${name}`,
    identity: (name: string) => `no runner with git identity ${name}`,
} as const;

export interface IHintContext {
    now: Date;
    viewerOrgAdmin: boolean;
    /** Display names, at most 3, for a member's budget/credential hint. */
    admins: string[];
    /** The run's runner first, else the owner's by last_seen desc. */
    runners: Array<{ id: string; name: string; online: boolean; last_seen_at: string | null; capabilities: IRunnerCapabilities | null }>;
    /** The run's repo's server credential. */
    credential: { id: string; name: string } | null;
    /** `providerFor(repo.git_url).id`. */
    provider: GitProviderId | null;
    /** The repo's host name (`github.example.com`), for a `gh -h` command. */
    host?: string | null;
    projectId: string | null;
    workflowId: string | null;
    /** A Task with no owner: only shared runners can take it, so there is no "your runner" (review M6). */
    ownerless?: boolean;
}

type HintCli = 'claude' | 'codex' | 'copilot' | 'gemini' | 'opencode' | 'gh' | 'glab';

/** Install and login commands per CLI (F3: kept on the server; the runner page and hints carry them). */
export const CLI_FIX_COMMANDS: Record<HintCli, { install: string | null; login: string }> = {
    // `claude auth login` checked against Claude Code's own `claude auth --help`.
    claude: { install: 'npm i -g @anthropic-ai/claude-code', login: 'claude auth login' },
    codex: { install: 'npm i -g @openai/codex', login: 'codex login' },
    copilot: { install: 'npm i -g @github/copilot', login: 'copilot then /login' },
    // https://github.com/google-gemini/gemini-cli: the first interactive run asks for the auth method.
    gemini: { install: 'npm i -g @google/gemini-cli', login: 'gemini' },
    // `opencode auth` is the alias of `opencode providers` (opencode-ai 1.19.5 `--help`).
    opencode: { install: 'npm i -g opencode-ai', login: 'opencode auth login' },
    gh: { install: null, login: 'gh auth login' },
    glab: { install: null, login: 'glab auth login' },
};

const CLI_NAME: Record<HintCli, string> = { ...CLI_LABEL, gh: 'GitHub CLI', glab: 'GitLab CLI' };

/**
 * The not-signed-in wording each AI CLI prints. `step-error-retry.ts` treats every one of these as
 * permanent (no automatic retry), so this list is exactly the login lines it had before.
 * ponytail: the CLI per line is a best guess from its wording (P12 verifies it per CLI).
 */
export const CLI_LOGIN_PATTERNS: ReadonlyArray<{ cli: HintCli; re: RegExp }> = [
    // Claude Code: "Invalid API key · Please run /login", "Not logged in · Please run /login",
    // the API's `authentication_error`, "OAuth token has expired".
    { cli: 'claude', re: /invalid api key/i },
    { cli: 'claude', re: /please run \/login/i },
    { cli: 'claude', re: /\bnot logged in\b/i },
    { cli: 'claude', re: /authentication[_ ](error|failed|required)/i },
    // Copilot CLI: "No authentication information found."
    { cli: 'copilot', re: /no authentication information/i },
    { cli: 'claude', re: /oauth token (has )?expired/i },
    // Codex: "unexpected status 401 Unauthorized".
    { cli: 'codex', re: /\b401\b.*unauthori[sz]ed|unauthori[sz]ed.*\b401\b/i },
];

/**
 * Hint-only login lines: not in `CLI_LOGIN_PATTERNS`, so the retry rule does not change.
 * Gemini CLI exits 41 (FATAL_AUTHENTICATION_ERROR) with "Please set an Auth method in your
 * settings.json or specify one of the following environment variables…" (W10 review M5;
 * https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/authentication.md).
 */
const HINT_ONLY_LOGIN: ReadonlyArray<{ cli: HintCli; re: RegExp }> = [{ cli: 'gemini', re: /please set an auth method/i }];

function ago(iso: string | null, now: Date): string {
    if (!iso) return 'never';
    const min = Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000));
    if (min < 60) return `${min} min ago`;
    if (min < 60 * 24) return `${Math.floor(min / 60)} h ago`;
    return `${Math.floor(min / (60 * 24))} d ago`;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const hint = (kind: IFailureHint['kind'], message: string, fix: string, command: string | null = null, link: IFailureHint['link'] = null): IFailureHint => ({
    kind,
    message,
    fix,
    command,
    link,
});

/** Shared pieces of the copy, worked out once per call. */
function parts(ctx: IHintContext) {
    const runner = ctx.runners[0] ?? null;
    const generic = !ctx.provider || ctx.provider === 'generic';
    return {
        runner,
        /** "Runner <r>"; "Your runner" when none is known; "Shared runners" for an ownerless Task. */
        subject: runner ? `Runner ${runner.name}` : ctx.ownerless ? 'Shared runners' : 'Your runner',
        has: !runner && ctx.ownerless ? 'have' : 'has',
        on: runner?.name ?? 'the runner',
        open: runner
            ? { label: `Open ${runner.name}`, href: `/runners/${runner.id}` }
            : ctx.ownerless
              ? { label: 'Runners', href: '/admin/runners' }
              : { label: 'My runners', href: '/runners' },
        /** `<Host>` at the start of a sentence, and mid-sentence. */
        Host: generic ? 'Your git host' : GIT_PROVIDER_LABELS[ctx.provider as GitProviderId],
        host: generic ? 'your git host' : GIT_PROVIDER_LABELS[ctx.provider as GitProviderId],
        who: ctx.credential ? `credential "${ctx.credential.name}"` : "the runner's git login",
        admins: ctx.admins.length > 0 ? ` (${ctx.admins.join(', ')})` : '',
    };
}

const ADMIN_CREDENTIALS = { label: 'Service credentials', href: '/admin/credentials' };

function cliLoginHint(cli: HintCli, ctx: IHintContext): IFailureHint {
    const p = parts(ctx);
    return hint(
        'cli_not_logged_in',
        `${p.subject}: ${CLI_NAME[cli]} is not logged in`,
        "On that machine, run the command below and finish the login, then press Re-check on the runner's page.",
        CLI_FIX_COMMANDS[cli].login,
        p.open,
    );
}

type Rule = (text: string, ctx: IHintContext) => IFailureHint | null;

const runnerNone = () => hint('runner_none', 'You have no runner yet', 'Install one on the machine that should do the work, then start it.', null, { label: 'Add a runner', href: '/runners' });
function runnerOffline(name: string, ctx: IHintContext): IFailureHint {
    const seen = ctx.runners.find((r) => r.name === name)?.last_seen_at ?? null;
    return hint('runner_offline', `Runner ${name} is offline (last seen ${ago(seen, ctx.now)})`, 'Start it on its machine.', `atlas-runner run --name ${name}`, { label: 'My runners', href: '/runners' });
}

// First hit wins. The exact wait reasons come first, then git host wording (whose
// "Authentication failed for" would otherwise read as an AI CLI login), then the CLI logins.
const RULES: Rule[] = [
    // `RUNNER_WAIT.none` and `userRunner`'s "No runner online…": offline when the owner has a runner.
    (t, ctx) => (/^no runner online/i.test(t) ? (ctx.runners[0] ? runnerOffline(ctx.runners[0].name, ctx) : runnerNone()) : null),
    // `userRunner` / `runnerOfflineError` / a park waiting on the run's runner / a lost step.
    (t, ctx) => {
        const m = t.match(/Runner (\S+) is offline|Waiting for runner ([^\s:]+)|runner went offline/i);
        if (!m) return null;
        const name = m[1] ?? m[2] ?? ctx.runners[0]?.name;
        return name ? runnerOffline(name, ctx) : runnerNone();
    },
    // `RUNNER_WAIT.cli`, and the runner's ENOENT marker on an agent step.
    (t, ctx) => {
        const m = t.match(/^missing CLI (claude|codex|copilot|gemini|opencode|ollama)\b|\[error-kind:cli_not_installed:\{"binary":"(claude|codex|copilot|gemini|opencode)"/);
        if (!m) return null;
        const raw = (m[1] ?? m[2]) as HintCli | 'ollama';
        const cli: HintCli = raw === 'ollama' ? 'claude' : raw;
        const p = parts(ctx);
        return hint('cli_missing', `${p.subject} ${p.has} no ${CLI_NAME[cli]}`, "Install it on that machine, then press Re-check on the runner's page.", CLI_FIX_COMMANDS[cli].install, p.open);
    },
    (t, ctx) => (t === RUNNER_WAIT.gh ? cliLoginHint('gh', ctx) : t === RUNNER_WAIT.glab ? cliLoginHint('glab', ctx) : null),
    (t, ctx) => {
        const m = t.match(/^missing tool (\S+)/);
        if (!m) return null;
        const p = parts(ctx);
        const tool = m[1] as string;
        const envFile = p.runner?.capabilities?.env_file ? ` (${p.runner.capabilities.env_file})` : '';
        return hint('tool_missing', `${p.subject} ${p.has} no ${tool}`, `Install ${tool} there, or put its folder on PATH in the runner's env file${envFile}, then press Re-check.`, null, p.open);
    },
    (t, ctx) => {
        const m = t.match(/^no runner labelled (.+)/);
        return m ? hint('runner_labels', `${ctx.ownerless ? 'No shared runner' : 'No runner of yours'} has the label ${m[1]}`, "Add the label on your runner's page, or remove it from the workflow.", null, parts(ctx).open) : null;
    },
    // `RUNNER_WAIT.identity`, and the runner's own refusal (`git-identity.ts`); before the git host rules, which its reason can match.
    (t, ctx) => {
        const m = t.match(/^no runner with git identity (\S+)|Git identity "([^"]+)" cannot be used/);
        if (!m) return null;
        const p = parts(ctx);
        return hint(
            'git_identity',
            `${p.subject} cannot use the git identity ${m[1] ?? m[2]}`,
            "Set it up on that machine with the command below, then press Re-check on the runner's page. Or choose another identity in the project's Setup tab.",
            `atlas-runner identity add --name ${p.runner?.name ?? '<runner>'} --bot <folder>`,
            p.open,
        );
    },
    // budgets.ts `budgetBlock`: the reason as given (first line only).
    (t, ctx) => {
        const m = t.match(/^Over budget: .*/);
        if (!m) return null;
        const reason = m[0].slice(0, 200);
        return ctx.viewerOrgAdmin
            ? hint('budget_blocked', reason, 'Raise or remove the budget in Admin → Budgets. Queued work starts as soon as spend is under it.', null, { label: 'Budgets', href: '/admin/budgets' })
            : hint('budget_blocked', reason, `Ask an org admin${parts(ctx).admins} to raise it, or wait for next month.`);
    },
    (t, ctx) =>
        /^Project setup script failed/.test(t)
            ? hint(
                  'setup_failed',
                  `The project's setup script failed on ${parts(ctx).on}`,
                  'Open the project\'s Setup tab and press "Test on my runner" to see its output on your machine.',
                  null,
                  ctx.projectId ? { label: 'Setup tab', href: `/projects/${ctx.projectId}?tab=setup` } : null,
              )
            : null,
    // GitHub: https://docs.github.com/en/enterprise-cloud@latest/authentication/authenticating-with-saml-single-sign-on/authorizing-a-personal-access-token-for-use-with-saml-single-sign-on
    // ("The '<org>' organization has enabled or enforced SAML SSO. To access this repository, you must
    // re-authorize the OAuth Application"; gh: "re-authorize the token").
    (t, ctx) => {
        if (!/SAML SSO|re-authorize the token|enabled or enforced SAML/i.test(t)) return null;
        const p = parts(ctx);
        const message = `${p.Host} needs ${p.who} authorised for single sign-on`;
        if (ctx.credential) {
            return hint('credential_sso', message, `On ${p.host}, open the token's settings, choose Configure SSO and authorise your organisation. Then reply to continue.`, null, ctx.viewerOrgAdmin ? ADMIN_CREDENTIALS : null);
        }
        // SSO is GitHub's wording: the repo's own host, so a GitHub Enterprise Server repo gets its -h.
        return hint('credential_sso', message, `On ${p.on}, run the command below and approve the SSO prompt.`, `gh auth refresh -h ${ctx.host ?? 'github.com'}`);
    },
    // git-credentials.ts logs `[github-app-tokens] <verb> <url> -> <status>` when minting fails.
    (t, ctx) => {
        const m = t.match(/\[github-app-tokens\] \w+ \S+ -> (401|404)/);
        if (!m) return null;
        const who = ctx.credential ? `GitHub App credential "${ctx.credential.name}"` : 'The GitHub App credential';
        const fix =
            m[1] === '401' ? 'The app ID or private key is wrong. Update the credential.' : "The app is not installed on this repository's owner. Install it on GitHub, then reply to continue.";
        return hint('github_app', `${who} could not get a token (HTTP ${m[1]})`, fix, null, ctx.viewerOrgAdmin ? ADMIN_CREDENTIALS : null);
    },
    // git over HTTPS: "fatal: Authentication failed for '<url>'", with prompts off an expired token is
    // "could not read Username for '<url>': terminal prompts disabled", "The requested URL returned error: 401";
    // GitLab: "HTTP Basic: Access denied" (https://docs.gitlab.com/topics/git/troubleshooting_git/);
    // Bitbucket: "Invalid username or password"; GitHub REST and gh: "Bad credentials"
    // (https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api).
    (t, ctx) => {
        if (!/Authentication failed for|could not read Username|terminal prompts disabled|Invalid username or password|HTTP Basic: Access denied|returned error: 401|Bad credentials/i.test(t)) return null;
        const p = parts(ctx);
        const message = `${p.Host} rejected ${p.who}`;
        if (!ctx.credential) return hint('credential_rejected', message, `On ${p.on}, sign in to ${p.host} again (gh auth login, glab auth login, or your git credential helper).`);
        if (ctx.viewerOrgAdmin) return hint('credential_rejected', message, 'Renew the token and save it in Admin → Service credentials.', null, ADMIN_CREDENTIALS);
        return hint('credential_rejected', message, `Ask an org admin${p.admins} to renew credential "${ctx.credential.name}".`);
    },
    // Before push_hook: GitHub's GH006 line also says "protected branch hook declined".
    // https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches
    // GitLab: "You are not allowed to push code to protected branches on this project."
    // (https://docs.gitlab.com/user/project/repository/branches/protected/); Bitbucket: "branch restriction"
    // (https://support.atlassian.com/bitbucket-cloud/docs/use-branch-permissions/).
    (t, ctx) => {
        if (!/GH006|protected branch|can only be modified through pull requests|branch restriction/i.test(t)) return null;
        const p = parts(ctx);
        return hint(
            'push_protected',
            `${p.Host} refused the push: the branch is protected`,
            `Let the workflow open a pull request instead (turn off "Push to the default branch"), or ask a repository admin to let ${p.who} push there.`,
            null,
            ctx.workflowId ? { label: 'Open the workflow', href: `/workflows/${ctx.workflowId}` } : null,
        );
    },
    // git: "! [remote rejected] <ref> (pre-receive hook declined)"
    // (https://docs.github.com/en/enterprise-server@latest/admin/enforcing-policies/enforcing-policy-with-pre-receive-hooks).
    (t, ctx) =>
        /pre-receive hook declined|hook declined|\[remote rejected\]/i.test(t)
            ? hint(
                  'push_hook',
                  `${parts(ctx).Host}'s server hook refused the push`,
                  "The hook's own message is in the log above (often a commit-message rule, a file-size limit or a secret scanner). Fix it on the Task's branch, then reply to continue.",
              )
            : null,
    // GitHub: "remote: Permission to <owner>/<repo>.git denied to <user>."; GitLab: "You are not allowed
    // to push code to this project." (https://docs.gitlab.com/user/permissions/); HTTPS: "returned error: 403".
    (t, ctx) => {
        if (!/Permission to .* denied|not allowed to push code to this project|returned error: 403|\bForbidden\b/i.test(t)) return null;
        const { who } = parts(ctx);
        const fix: Record<GitProviderId, string> = {
            github: `Give ${who} write access (repository Settings → Collaborators and teams), or use a credential that has it.`,
            gitlab: `Give ${who} at least the Developer role on the project.`,
            bitbucket: `Give ${who} Write permission (Repository settings → Repository permissions).`,
            bitbucket_dc: `Give ${who} the Repository write permission.`,
            generic: `Give ${who} write access on your git host.`,
        };
        return hint('push_forbidden', `${cap(who)} cannot write to this repository`, fix[ctx.provider ?? 'generic']);
    },
    // git: "! [rejected] <ref> (non-fast-forward)" / "(fetch first)"; "the tip of your current branch is behind".
    (t) =>
        /non-fast-forward|fetch first|tip of your current branch is behind/i.test(t)
            ? hint('push_behind', 'Someone pushed to the branch while Atlas worked, and the automatic rebase failed', 'Resolve the conflict on the branch (open a terminal on the Task), push, then reply to continue.')
            : null,
    (t, ctx) => {
        const hit = [...CLI_LOGIN_PATTERNS, ...HINT_ONLY_LOGIN].find((p) => p.re.test(t));
        return hit ? cliLoginHint(hit.cli, ctx) : null;
    },
];

/** The fix for a failure or wait reason; null when no rule knows it. */
export function failureHint(text: string, ctx: IHintContext): IFailureHint | null {
    for (const rule of RULES) {
        const h = rule(text, ctx);
        if (h) return h;
    }
    return null;
}

/**
 * F17 at response time: a stored park hint is worked out with the Task owner's role, so it can carry
 * an `/admin` link. A viewer who is not an org admin gets it without that link (the web hides it too).
 */
export function runForViewer<T extends { park_hint: IFailureHint | null; children?: Array<{ park_hint: IFailureHint | null }> }>(run: T, orgAdmin: boolean): T {
    if (orgAdmin) return run;
    const strip = (h: IFailureHint | null): IFailureHint | null => (h?.link?.href.startsWith('/admin') ? { ...h, link: null } : h);
    return {
        ...run,
        park_hint: strip(run.park_hint),
        ...(run.children ? { children: run.children.map((c) => ({ ...c, park_hint: strip(c.park_hint) })) } : {}),
    };
}

// Not `\S+`: a login hint reads "Runner <name>: …", and the colon stays.
const RUNNER_SUBJECT = /^(Runner [^\s:]+|Your runner|Shared runners)/;

/**
 * F16 on every surface (reviews M3, M6): what a viewer who is neither the Task owner nor an org
 * admin reads in place of a hint that names the owner's runner, its link or a command for it.
 * `who` is the owner's display name, null for an ownerless Task. Other hints come back as they are.
 */
export function hintForOthers(h: IFailureHint, who: string | null): IFailureHint {
    const they = who ? 'They need to' : 'An org admin needs to';
    const theirs = who ? `${who}'s runner` : 'A shared runner';
    const generic = (message: string, fix: string, link: IFailureHint['link'] = null): IFailureHint => ({ kind: h.kind, message, fix, command: null, link });
    switch (h.kind) {
        case 'runner_none':
            return generic(who ? `${who} has no runner yet` : 'No shared runner is set up', `${they} add one.`);
        case 'runner_offline':
            return generic(who ? `Waiting for ${who}'s runner` : 'Waiting for a shared runner', `${they} start it.`);
        case 'cli_missing':
            return generic(h.message.replace(RUNNER_SUBJECT, theirs).replace(/ have no /, ' has no '), `${they} install it on that machine.`);
        case 'tool_missing':
            return generic(h.message.replace(RUNNER_SUBJECT, theirs).replace(/ have no /, ' has no '), `${they} install it on that machine or put it on PATH in the runner's env file.`);
        case 'git_identity':
            return generic(h.message.replace(RUNNER_SUBJECT, theirs), `${they} set it up on that machine.`);
        case 'cli_not_logged_in':
            return generic(h.message.replace(RUNNER_SUBJECT, theirs), `${they} log in on that machine.`);
        case 'runner_labels':
            return generic(h.message.replace(/^No runner of yours/, who ? `No runner of ${who}'s` : 'No shared runner'), `${they} add the label on a runner, or remove it from the workflow.`);
        case 'setup_failed':
            return generic(h.message.replace(/ failed on .*$/, ` failed on ${who ? `${who}'s runner` : 'a shared runner'}`), h.fix, h.link);
        case 'credential_sso':
        case 'credential_rejected':
            // Only the no-credential variants name the runner ("On <runner>, …").
            // Not `fix.startsWith('On ')`: the credential SSO fix starts "On <host>, …" and names no runner.
            return h.message.includes("the runner's git login") ? generic(h.message, `${they} sign in to the git host again on that runner.`) : h;
        default:
            return h;
    }
}
