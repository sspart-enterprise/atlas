// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { credentialsService } from './credentials.js';
import { projectsService } from './projects.js';
import { broadcastSSE } from '../routes/events.js';
import { type SseScope } from './sse-streams.js';
import { gitInvokeEnv } from './git-env.js';
import { buildGitAuth, cleanupGitConfig } from './git-credentials.js';
import { gitAuthHeader } from './git-providers/provider-id.js';
import type { SSEEvent } from '@atlas/shared';

const execFileP = promisify(execFile);

export function injectToken(repoUrl: string, username: string, token: string): string {
    const u = new URL(repoUrl);
    u.username = encodeURIComponent(username);
    u.password = encodeURIComponent(token);
    return u.toString();
}

function cleanUrl(repoUrl: string): string {
    const u = new URL(repoUrl);
    u.username = '';
    u.password = '';
    return u.toString();
}

export interface StartCloneInput {
    repo_url: string;
    credential_id: string;
    project_name: string;
    issue_key_prefix: string;
    default_branch: string;
    destination: string;
    /** Client-chosen job id (it subscribes before the POST); else a fresh UUID. */
    clone_id?: string | undefined;
    /** Who hears the progress (the caller who started it). */
    scope: SseScope;
}

/**
 * What a finished clone registers. Default: a new project (the clone is its
 * primary repo). Adding a repo to an existing project passes its own
 * (ADR 0017).
 */
export type OnCloned = (clone: { git_url: string; git_path: string }) => Promise<Pick<SSEEvent, 'project' | 'repo'>>;

export async function startClone(input: StartCloneInput, onCloned?: OnCloned): Promise<string> {
    const cred = await credentialsService.get(input.credential_id);
    if (!cred) throw new Error(`Credential ${input.credential_id} not found`);

    const cloneId = input.clone_id ?? randomUUID();
    const token = await credentialsService.getToken(input.credential_id, input.repo_url);
    // A Bearer header (Bitbucket Data Center) has no URL-userinfo form: git would
    // send userinfo as basic. That token goes in buildGitAuth's host-scoped
    // extraheader config instead; every basic token rides in the URL as before.
    const bearer = !gitAuthHeader(cred.host, cred.username, token, cred.label).startsWith('AUTHORIZATION: basic ');
    const auth = bearer ? await buildGitAuth(input.credential_id, input.repo_url) : null;
    // The row went away in between: stop, never fall back to the token in the URL.
    if (bearer && !auth) throw new Error(`Credential ${input.credential_id} not found`);
    const authedUrl = bearer ? input.repo_url : injectToken(input.repo_url, cred.username, token);
    const cleanup = () => cleanupGitConfig(auth?.configDir ?? null);

    // Mirrors the pattern in reclone-runner.ts:101 — scrub the token from
    // every string that git may echo back to the SSE stream (progress lines,
    // error messages including the credential-embedded remote URL that git
    // sometimes prints on failure). Splitting-and-joining avoids RegExp-
    // escape footguns on tokens that contain regex metachars.
    const encodedToken = encodeURIComponent(token);
    const redact = (line: string): string =>
        line.split(token).join('***').split(encodedToken).join('***');

    broadcastSSE({ type: 'clone_status', cloneId, status: 'cloning' }, input.scope);

    // `credential.helper=` (empty) disables every configured helper, including
    // OS-level credential managers that would otherwise intercept the clone.
    // Auth ends up entirely in the URL (basic auth), which is fine for the
    // duration of this single call — we rewrite the remote to a credential-less
    // URL the moment the clone finishes (see `remote set-url` below).
    const child = spawn(
        'git',
        [
            '-c',
            'credential.helper=',
            'clone',
            '--progress',
            '--branch',
            input.default_branch,
            '--',
            authedUrl,
            input.destination,
        ],
        {
            // Auth lives in `authedUrl` (basic), so `gitInvokeEnv(null)` is
            // right — silencers only; a Bearer token's config is the one
            // exception (above). The previous partial env omitted
            // `GIT_CONFIG_NOSYSTEM`, which on Windows could let
            // `/etc/gitconfig`'s `credential.helper = manager` race the
            // URL-embedded auth and pop a GCM modal during clone.
            env: gitInvokeEnv(auth?.configPath ?? null),
            windowsHide: true,
        },
    );

    const stderrBuf: string[] = [];

    const emit = (text: string, stream: 'stdout' | 'stderr'): void => {
        for (const raw of text.split(/\r?\n/)) {
            const line = redact(raw.trimEnd());
            if (!line) continue;
            if (stream === 'stderr') stderrBuf.push(line);
            broadcastSSE({ type: 'clone_output', cloneId, output: line }, input.scope);
        }
    };

    child.stdout.on('data', (b: Buffer) => emit(b.toString(), 'stdout'));
    child.stderr.on('data', (b: Buffer) => emit(b.toString(), 'stderr'));

    child.on('close', async (code) => {
        cleanup();
        if (code === 0) {
            try {
                await execFileP(
                    'git',
                    [
                        '-C',
                        input.destination,
                        'remote',
                        'set-url',
                        'origin',
                        cleanUrl(input.repo_url),
                    ],
                    { env: gitInvokeEnv(null) },
                );
                // Workstream #2 — enable Windows long-path handling so
                // future `git worktree remove` calls don't strand on
                // pnpm/.next trees that exceed MAX_PATH. The flag also
                // lives in `scrubSharedConfigDuplicateAuth` (defensive
                // re-apply on every `ensureWorktree`), but setting it
                // here means a fresh clone is correct from the first
                // run. No-op on non-Windows.
                await execFileP(
                    'git',
                    [
                        '-C',
                        input.destination,
                        'config',
                        '--local',
                        'core.longpaths',
                        'true',
                    ],
                    { env: gitInvokeEnv(null) },
                ).catch(() => undefined);
                await credentialsService.markUsed(input.credential_id);
                const clone = { git_url: cleanUrl(input.repo_url), git_path: input.destination };
                // ADR 0018 — creating a project creates its first repo too, and
                // the event carries both: the UI shows the repo's path and branch.
                const registered = onCloned
                    ? await onCloned(clone)
                    : await projectsService.createFromClone({
                          name: input.project_name,
                          issue_key_prefix: input.issue_key_prefix,
                          ...clone,
                          credential_id: input.credential_id,
                          default_branch: input.default_branch,
                      });
                broadcastSSE({ type: 'clone_completed', cloneId, status: 'ready', ...registered }, input.scope);
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                broadcastSSE({ type: 'clone_error', cloneId, status: 'error', errorDetail: redact(msg) }, input.scope);
            }
        } else {
            broadcastSSE({
                type: 'clone_error',
                cloneId,
                status: 'error',
                errorDetail: redact(stderrBuf.join('\n')) || `git exited with code ${code}`,
            }, input.scope);
        }
    });

    child.on('error', (err) => {
        cleanup();
        broadcastSSE({ type: 'clone_error', cloneId, status: 'error', errorDetail: redact(err.message) }, input.scope);
    });

    return cloneId;
}
