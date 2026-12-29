// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { gitInvokeEnv } from './git-env.js';
import { buildGitConfig, cleanupGitConfig } from './git-credentials.js';

const exec = promisify(execFile);

export interface ProjectGitStatus {
    localHead: string;
    remoteHead: string;
    behind: number;
    uncommitted: number;
}

// With a credential, the remote fetch authenticates through the same
// per-call config file every other credentialed git step uses
// (`buildGitConfig`): off argv, credential helpers disabled, and for a
// GitLab or generic token scoped to `gitUrl`'s host, so a rewritten
// `origin` or a submodule on another host never receives it. Without one
// (none attached, deleted, unmintable or of another provider) we skip the
// fetch and report local-only status; a naked `git fetch` would wake the
// system credential manager.
export async function getProjectGitStatus(
    cwd: string,
    branch: string,
    credentialId: string | null,
    gitUrl: string,
): Promise<ProjectGitStatus> {
    const { configPath: gitConfigPath } = await buildGitConfig(credentialId, gitUrl).catch(() => ({
        configPath: null,
    }));
    const env = gitInvokeEnv(null);

    try {
        if (gitConfigPath) {
            const authedEnv = gitInvokeEnv(gitConfigPath);
            await exec(
                'git',
                ['-C', cwd, 'fetch', '--prune', 'origin'],
                { env: authedEnv, timeout: 30_000 },
            ).catch(() => undefined);
        }

        const [headRes, remoteRes, behindRes, dirtyRes] = await Promise.all([
            exec('git', ['-C', cwd, 'rev-parse', '--short', 'HEAD'], { env }),
            exec('git', ['-C', cwd, 'rev-parse', '--short', `origin/${branch}`], { env }).catch(() => ({
                stdout: '',
            })),
            exec('git', ['-C', cwd, 'rev-list', '--count', `HEAD..origin/${branch}`], { env }).catch(() => ({
                stdout: '0',
            })),
            exec('git', ['-C', cwd, 'status', '--porcelain'], { env }),
        ]);
        return {
            localHead: headRes.stdout.trim(),
            remoteHead: remoteRes.stdout.trim(),
            behind: Number(behindRes.stdout.trim()) || 0,
            uncommitted: dirtyRes.stdout.split('\n').filter((l) => l.trim().length > 0).length,
        };
    } finally {
        cleanupGitConfig(gitConfigPath);
    }
}
