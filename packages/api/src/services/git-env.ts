// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Per-invocation env for every orchestrator git/gh shell-out.
 *
 * Lifted from `worktree-orchestrator.ts` so every service that shells out to git
 * shares the same shape. Previously each file rolled its own partial env block
 * (some missed `GIT_CONFIG_NOSYSTEM`, some had no env at all) which on Windows
 * leaked through to Git for Windows's bundled GCM via `/etc/gitconfig`'s
 * `credential.helper = manager` — surfacing as a modal popup right after the
 * agent's run-end push (the cleanup fetch was the loudest offender; see
 * `cleanupWorktreeAfterPush`).
 *
 * Locks down every interactive credential path so we never block on GCM:
 *   - `GIT_CONFIG_NOSYSTEM=1` skips `/etc/gitconfig`. Git for Windows ships
 *     `credential.helper = manager` there — that file is the actual source of
 *     the GCM popups when our per-call temp global config is missing (e.g. the
 *     project has no credential row).
 *   - `GIT_TERMINAL_PROMPT=0` silences tty prompts.
 *   - `GCM_INTERACTIVE` / `GCM_GUI_PROMPT` / `GCM_MODAL_PROMPT` are three
 *     flavours of GCM-Core silence flag (different versions read different
 *     ones; setting all three is cheap and complete).
 *
 * When a credential is wired, `GIT_CONFIG_GLOBAL` points at a per-call temp
 * file containing `http.extraheader = AUTHORIZATION: basic <b64>`. Build that
 * tempfile via `buildGitConfig` from `./git-credentials.ts` and pass its path.
 * Pass `null` for local-only git calls (worktree remove, branch -D, status,
 * log, rev-parse, config get/set) — they don't touch the network so they don't
 * need the credential, but the GCM silencers still matter because some local
 * git operations on Windows still probe the helper chain.
 */
/**
 * Variables a running Claude Code session exports to its children. When Atlas
 * itself is started from a Claude Code terminal, every claude it spawns would
 * otherwise believe it is a child of that session — and skip writing its own
 * transcript, which empties the Terminal history. Named one by one: other
 * CLAUDE_CODE_* vars (USE_BEDROCK, OAUTH_TOKEN, …) are Owner config and stay.
 */
const PARENT_CLAUDE_SESSION_VARS = [
    'CLAUDECODE',
    'CLAUDE_PID',
    'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_SESSION_ID',
    'CLAUDE_CODE_CHILD_SESSION',
    'CLAUDE_CODE_SESSION_ATTENDED',
    'CLAUDE_CODE_MESSAGING_SOCKET',
    'CLAUDE_CODE_MESSAGING_TOKEN',
    'CLAUDE_CODE_EXECPATH',
];

/**
 * The API server's own secrets. Every git, CLI, agent, terminal and setup
 * script child runs code a user or a model chose, so none sees them; a
 * denylist, not `gateEnv`'s allowlist, because each CLI reads its own auth
 * env (ANTHROPIC_API_KEY, CLAUDE_CODE_*, …) that a list of ours would miss.
 */
const SERVER_SECRET_ENV = /^(ATLAS_MASTER_KEY|ATLAS_ASSISTANT_LIVE_KEY|(TEST_)?DATABASE_URL|POSTGRES_\w*|PG\w*)$/;

/** `process.env` for a child: no parent Claude session, no server secrets. */
export function hostEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    for (const key of PARENT_CLAUDE_SESSION_VARS) delete env[key];
    for (const key of Object.keys(env)) if (SERVER_SECRET_ENV.test(key)) delete env[key];
    return env;
}

export function gitInvokeEnv(
    gitConfigPath: string | null,
    ghToken?: string | null,
): NodeJS.ProcessEnv {
    return {
        ...hostEnv(),
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GCM_INTERACTIVE: 'Never',
        GCM_GUI_PROMPT: 'false',
        GCM_MODAL_PROMPT: 'false',
        ...(gitConfigPath ? { GIT_CONFIG_GLOBAL: gitConfigPath } : {}),
        // `gh` reads its auth from GH_TOKEN / GITHUB_TOKEN env vars before
        // consulting `~/.config/gh/hosts.yml`. Without these, `gh pr create`
        // in a spawned shell would fall back to the developer's own
        // `gh auth login` and the resulting PR would be attributed to
        // them even though `git commit`/`git push` (which read
        // `GIT_CONFIG_GLOBAL`) run as the bot. Passing the same token
        // that lives in `http.extraheader` keeps both tools in sync.
        ...(ghToken ? { GH_TOKEN: ghToken, GITHUB_TOKEN: ghToken } : {}),
    };
}

/**
 * The bash to spawn. On Windows a bare `bash` is often WSL's launcher (first on
 * PATH wherever Docker Desktop is), which cannot use the Windows paths it is
 * given; Git is required, so use the one it ships: `<git>/bin/bash.exe`.
 */
export function gitBash(): string {
    if (process.platform !== 'win32') return 'bash';
    try {
        const exe = join(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '..', '..', '..', 'bin', 'bash.exe');
        return existsSync(exe) ? exe : 'bash';
    } catch {
        return 'bash';
    }
}
