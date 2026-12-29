// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { broadcastSSE } from '../routes/events.js';
import { projectReposService } from './project-repos.js';
import { buildGitAuth, cleanupGitConfig } from './git-credentials.js';
import { CredentialMismatchError } from './git-providers/provider-id.js';
import { gitInvokeEnv } from './git-env.js';
import { withProjectGitLock } from './project-git-lock.js';
import { notificationsService } from './notifications.js';

export interface StartRecloneInput {
    repoId: string;
    destination: string;
    branch: string;
    /** Chosen by the client so it can subscribe before POSTing (see RecloneProjectSchema). */
    recloneId?: string;
}

interface GitSpawnResult {
    code: number;
    stdout: string;
    stderr: string;
}

// Run a git command in a subprocess, capturing stdout/stderr. The caller
// decides what to broadcast — we never echo lines from here, because the
// reclone flow needs to redact secrets before any output crosses the
// SSE boundary.
function runGit(
    args: string[],
    cwd: string,
    onLine: (line: string, stream: 'stdout' | 'stderr') => void,
    gitConfigPath: string | null = null,
): Promise<GitSpawnResult> {
    return new Promise((resolve) => {
        // Fetch and pull pass the `buildGitAuth` config file, so the auth
        // header stays off argv (`ps` shows argv to every local user) and,
        // for a GitLab or generic token, is scoped to the repo's host. The
        // other steps need silencers only. The full silencer env matters on
        // Windows, where `/etc/gitconfig`'s `credential.helper = manager`
        // would otherwise fire mid-reclone.
        const child = spawn('git', args, {
            cwd,
            env: gitInvokeEnv(gitConfigPath),
            windowsHide: true,
        });
        let stdoutBuf = '';
        let stderrBuf = '';
        const emit = (text: string, stream: 'stdout' | 'stderr'): void => {
            for (const raw of text.split(/\r?\n/)) {
                const line = raw.trimEnd();
                if (!line) continue;
                onLine(line, stream);
            }
        };
        child.stdout.on('data', (b: Buffer) => {
            const s = b.toString();
            stdoutBuf += s;
            emit(s, 'stdout');
        });
        child.stderr.on('data', (b: Buffer) => {
            const s = b.toString();
            stderrBuf += s;
            emit(s, 'stderr');
        });
        child.on('close', (code) => {
            resolve({ code: code ?? 1, stdout: stdoutBuf, stderr: stderrBuf });
        });
        child.on('error', (err) => {
            resolve({ code: 1, stdout: stdoutBuf, stderr: stderrBuf + err.message });
        });
    });
}

export async function startReclone(input: StartRecloneInput): Promise<string> {
    const repo = await projectReposService.get(input.repoId);
    if (!repo) throw new Error(`Repo ${input.repoId} not found`);

    const deleted = 'Original credential was deleted. Re-attach a credential in Settings -> Credentials.';
    if (!repo.credential_id) throw new Error(deleted);
    const auth = await buildGitAuth(repo.credential_id, repo.git_url).catch((err: unknown) => {
        if (err instanceof CredentialMismatchError) throw err;
        throw new Error(deleted);
    });
    if (!auth) throw new Error(deleted);
    const { token, configPath, configDir } = auth;
    const recloneId = input.recloneId ?? randomUUID();
    broadcastSSE({ type: 'reclone_status', recloneId, status: 'pending' }, { projectId: repo.project_id });

    const redact = (line: string): string => line.split(token).join('***');
    const emit = (line: string): void => {
        broadcastSSE({ type: 'reclone_output', recloneId, output: redact(line) }, { projectId: repo.project_id });
    };

    let stashPath: string | null = null;
    const collectedStderr: string[] = [];
    // The modal shows the error live; the notification is for an Owner who
    // closed it, and records that local changes may now sit in a stash.
    const fail = async (detail: string): Promise<void> => {
        broadcastSSE({ type: 'reclone_error', recloneId, status: 'error', errorDetail: detail }, { projectId: repo.project_id });
        await notificationsService
            .create({
                event_type: 'reclone_failed',
                project_id: repo.project_id,
                message: `Pull failed on "${repo.name}": ${detail.split('\n')[0]}${
                    stashPath ? ` Local changes were stashed to ${stashPath}.` : ''
                }`,
            })
            .catch(() => undefined);
    };

    // Same clone as worktree provisioning: serialize on the repo.
    void withProjectGitLock(repo.id, async () => {
        try {
            // 1. Detect dirty working tree
            const status = await runGit(
                ['-c', 'credential.helper=', 'status', '--porcelain'],
                input.destination,
                () => {
                    // status output goes to disk in step 2 if needed — don't stream
                },
            );
            if (status.code !== 0) {
                const msg = status.stderr.trim() || `git status failed with exit code ${status.code}`;
                emit(msg);
                await fail(redact(msg));
                return;
            }

            // 2. If dirty, stash + dump patch
            const isDirty = status.stdout.trim().length > 0;
            if (isDirty) {
                // The patch lives under .git: inside the working tree it would
                // be swept into this very stash (--include-untracked), and a
                // patch left behind would make the next pull's tree "dirty".
                const stashDir = join(input.destination, '.git', 'atlas-stash');
                const stamp = formatStamp(new Date());
                const stashFile = join(stashDir, `${stamp}.patch`);

                const diff = await runGit(
                    ['-c', 'credential.helper=', 'diff', 'HEAD'],
                    input.destination,
                    () => undefined,
                );

                emit(`Stashing local changes -> ${stashFile}`);
                const stashPush = await runGit(
                    [
                        '-c',
                        'credential.helper=',
                        'stash',
                        'push',
                        '--include-untracked',
                        '-m',
                        `atlas-reclone-${stamp}`,
                    ],
                    input.destination,
                    (line) => emit(line),
                );
                if (stashPush.code !== 0) {
                    emit(`git stash push failed with exit code ${stashPush.code}`);
                    await fail(redact(stashPush.stderr || `git stash push failed`));
                    return;
                }
                await mkdir(stashDir, { recursive: true });
                await writeFile(stashFile, diff.stdout, 'utf8');
                emit('Stashing local changes... ok');
                stashPath = stashFile;
            } else {
                emit('Stashing local changes... clean, skipped');
            }

            // 3. Fetch with the credential's config file
            emit('Fetching remote...');
            // `--` sentinel isolates positional args from option parsing so a
            // branch name / url beginning with `-` (or via a future DB
            // migration that widens the shape) can't be interpreted as
            // `--upload-pack=` / `--exec=` and become an argv-injection RCE.
            const fetchRes = await runGit(
                [
                    '-c',
                    'credential.helper=',
                    'fetch',
                    '--prune',
                    '--',
                    repo.git_url,
                    input.branch,
                ],
                input.destination,
                (line, stream) => {
                    if (stream === 'stderr') collectedStderr.push(line);
                    emit(line);
                },
                configPath,
            );
            if (fetchRes.code !== 0) {
                emit(`Fetch failed with exit code ${fetchRes.code}`);
                await fail(redact(
                        collectedStderr.join('\n') || `git fetch failed with exit code ${fetchRes.code}`,
                    ));
                return;
            }
            emit('Fetching remote... ok');

            // 4. Fast-forward only. git prints no commit count on a
            // fast-forward, so count old..new HEAD ourselves.
            const before = await runGit(['rev-parse', 'HEAD'], input.destination, () => undefined);
            const oldHead = before.code === 0 ? before.stdout.trim() : null;
            emit(`Fast-forwarding ${input.branch}...`);
            // `--` sentinel — see fetch above.
            const pullRes = await runGit(
                [
                    '-c',
                    'credential.helper=',
                    'pull',
                    '--ff-only',
                    '--',
                    repo.git_url,
                    input.branch,
                ],
                input.destination,
                (line, stream) => {
                    if (stream === 'stderr') collectedStderr.push(line);
                    emit(line);
                },
                configPath,
            );
            if (pullRes.code !== 0) {
                emit(`Fast-forward failed with exit code ${pullRes.code}`);
                await fail(redact(
                        collectedStderr.join('\n') || `git pull failed with exit code ${pullRes.code}`,
                    ));
                return;
            }

            let commitsPulled: number | null = null;
            if (oldHead) {
                const count = await runGit(
                    ['rev-list', '--count', `${oldHead}..HEAD`],
                    input.destination,
                    () => undefined,
                );
                if (count.code === 0) commitsPulled = Number(count.stdout.trim());
            }
            emit(`Fast-forwarding ${input.branch}... ok`);

            // 2026-06-10 (Phase 5) — `.env` restore step removed. The
            // per-project setup runner (project-setup-runner.ts) is now
            // responsible for materialising whatever config files the
            // project needs from DB-stored secrets at agent-dispatch
            // time; reclone no longer writes a `.env` to the cloned
            // tree.

            broadcastSSE({
                type: 'reclone_completed',
                recloneId,
                status: 'ready',
                stashPath,
                commitsPulled,
            }, { projectId: repo.project_id });
        } catch (err) {
            await fail(redact(err instanceof Error ? err.message : String(err)));
        }
    }).finally(() => cleanupGitConfig(configDir));

    return recloneId;
}

// "yyyy-MM-dd-HHmmss" to match the legacy PS1 naming.
function formatStamp(d: Date): string {
    const pad = (n: number): string => n.toString().padStart(2, '0');
    return (
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-` +
        `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
    );
}
