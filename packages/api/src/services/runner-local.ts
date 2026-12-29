// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { AGENT_CLIS, CLI_DIALECT, type ICliAvailability, type ILocalRpcPayload, type ILocalRpcResult } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { callRunner, isRunnerOnline, onlineRunnerIds, runnerInfo } from './runner-rpc.js';
import { runnerOfflineError, userRunner } from './runner-exec.js';

// `local.rpc` and `hello.capabilities`: the questions only the
// user's own machine can answer — which CLIs it has, which folders it holds,
// and "open this repo in my file browser".

const RPC_TIMEOUT_MS = 30_000;

async function rpc(runnerId: string, payload: ILocalRpcPayload): Promise<ILocalRpcResult> {
    try {
        return await callRunner<ILocalRpcResult>(runnerId, 'local.rpc', payload, { timeoutMs: RPC_TIMEOUT_MS });
    } catch (err) {
        const message = (err as Error).message;
        if (/Path not found/.test(message)) throw new ApiError('not_found', message, 404);
        if (/not a directory/.test(message)) throw new ApiError('validation_error', message, 400);
        if (/not cloned on this runner/.test(message)) throw new ApiError('conflict', message, 409);
        throw new ApiError('conflict', message, 409);
    }
}

/** `GET /api/runners/:id/fs`: the standalone terminal's folder picker on the runner's machine. */
export async function runnerFs(runnerId: string, q: Record<string, string | undefined>): Promise<ILocalRpcResult> {
    if (!isRunnerOnline(runnerId)) throw await runnerOfflineError(runnerId);
    switch (q['op']) {
        case 'list':
            return rpc(runnerId, { op: 'fs.list', path: q['path'] ?? '' });
        case 'stat':
            if (!q['path']?.trim()) throw new ApiError('validation_error', 'path required', 400);
            return rpc(runnerId, { op: 'fs.stat', path: q['path'] });
        case 'join':
            if (!q['base'] || !q['name']) throw new ApiError('validation_error', 'base and name required', 400);
            return rpc(runnerId, { op: 'fs.join', base: q['base'], name: q['name'] });
        case 'home':
            return rpc(runnerId, { op: 'fs.home' });
        default:
            throw new ApiError('validation_error', 'op must be list, stat, join or home', 400);
    }
}

/** Reveal a repo: its clone on the caller's runner, preferably one that already has it. */
export async function revealOnRunner(userId: string, repoId: string): Promise<ILocalRpcResult> {
    const online = onlineRunnerIds();
    const withClone = await db
        .selectFrom('runner_checkouts as c')
        .innerJoin('runners as r', 'r.id', 'c.runner_id')
        .select('r.id')
        .where('c.repo_id', '=', repoId)
        .where('r.user_id', '=', userId)
        .where('r.revoked_at', 'is', null)
        .execute();
    const runnerId = withClone.map((r) => r.id).find((id) => online.includes(id)) ?? (await userRunner(userId));
    return rpc(runnerId, { op: 'reveal', repo_id: repoId });
}

/** `/api/cli/availability` in runner mode: what the caller's online runners, and shared ones, reported in their hello. */
export async function runnerCliAvailability(userId: string | null): Promise<ICliAvailability[]> {
    const online = onlineRunnerIds();
    const mine = userId
        ? (
              await db
                  .selectFrom('runners')
                  .select('id')
                  .where((eb) => eb.or([eb('user_id', '=', userId), eb('user_id', 'is', null)]))
                  .where('revoked_at', 'is', null)
                  .execute()
          )
              .map((r) => r.id)
              .filter((id) => online.includes(id))
        : [];
    const caps = mine.flatMap((id) => {
        const c = runnerInfo(id)?.capabilities;
        return c ? [c] : [];
    });
    return AGENT_CLIS.map((cli) => {
        const binary = CLI_DIALECT[cli];
        const key = cli === 'ollama' ? 'ollama' : binary;
        const found = caps.find((c) => c[key]);
        return { cli, binary, available: !!found, version: found?.versions[binary] ?? null };
    });
}
