// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App, Reply, Req } from '../http/app.js';
import type { WebSocket } from 'ws';
import { RunnerApproveSchema, RunnerDeviceCodeSchema, RunnerDeviceTokenSchema, SetGitIdentitySchema, UpdateRunnerSchema } from '@atlas/shared';
import { viewerOf, visibleProjectIds } from '../services/authz.js';
import { actingUserId, requireOrgAdmin, requireUser } from '../services/principal.js';
import { attachRunnerSocket } from '../services/runner-rpc.js';
import { replicaState } from '../services/replica.js';
import {
    approveDeviceCode,
    connectRequest,
    createDeviceCode,
    getRunnerDetail,
    listRunners,
    pollDeviceCode,
    probeRunner,
    revokeRunner,
    updateRunner,
} from '../services/runners.js';
import { ApiError } from '../utils/errors.js';
import { CLI_FIX_COMMANDS } from '../services/failure-hints.js';
import { clearGitIdentity, getGitIdentities, setGitIdentity } from '../services/git-identities.js';
import { runnerFs } from '../services/runner-local.js';
import { runnerTarball } from '../services/runner-package.js';
import { ATLAS_VERSION } from '../config.js';

const OwnRunnerLabelsSchema = UpdateRunnerSchema.pick({ labels: true }).strict();

// Runner registration, My runners, Admin → Runners and the gateway.
// Access rules live in services/authz-routes.ts.
export async function runnersRoutes(app: App) {
    // `curl` then `npm i -g ./atlas-runner.tgz`. Public — curl sends
    // no session cookie, and the package carries no secrets.
    app.get('/runner/atlas-runner.tgz', async (_req, reply) => {
        const body = await runnerTarball();
        return reply
            .type('application/gzip')
            .header('content-disposition', `attachment; filename="atlas-runner-${ATLAS_VERSION}.tgz"`)
            .send(body);
    });

    // The standalone terminal's folder picker lists the runner's machine (own runners only).
    app.get('/api/runners/:id/fs', async (req, reply) => {
        const { id } = req.params as { id: string };
        return reply.send(await runnerFs(id, req.query as Record<string, string | undefined>));
    });

    // `atlas-runner configure`: public (no account yet on that machine); the
    // code is worthless until a signed-in user approves it in the browser.
    app.post('/api/runners/device-code', async (req, reply) => {
        const body = RunnerDeviceCodeSchema.parse(req.body);
        return reply.status(201).send(await createDeviceCode(body));
    });

    app.post('/api/runners/device-code/token', async (req, reply) => {
        const body = RunnerDeviceTokenSchema.parse(req.body);
        return reply.send(await pollDeviceCode(body.device_code));
    });

    app.get('/api/runners/connect-requests/:code', async (req, reply) => {
        const { code } = req.params as { code: string };
        const found = await connectRequest(code);
        if (!found) throw new ApiError('not_found', 'This code is unknown or expired. Run atlas-runner configure again.', 404);
        return reply.send(found);
    });

    app.post('/api/runners/approve', async (req, reply) => {
        const body = RunnerApproveSchema.parse(req.body);
        // A shared runner has no owner and serves the org: org admins only.
        const user = body.shared ? requireOrgAdmin(req) : requireUser(req);
        const approved = await approveDeviceCode(body.user_code, user.id, body.approve, req.ip, body.shared ? { labels: body.labels ?? [] } : null);
        if (body.approve && !approved) throw new ApiError('not_found', 'This code is unknown or expired. Run atlas-runner configure again.', 404);
        return reply.send({ approved: Boolean(approved), runner_id: approved?.runner_id ?? null });
    });

    app.get('/api/runners', async (req, reply) => {
        // 'personal': the chat assistant (a run token) lists its person's runners too.
        return reply.send(await listRunners({ userId: await actingUserId(req) }));
    });

    // Which of their runners' git identities a person's work uses (ADR 0066).
    app.get('/api/me/git-identities', async (req, reply) => {
        return reply.send(await getGitIdentities(requireUser(req).id));
    });
    app.put('/api/me/git-identities', async (req, reply) => {
        const { identity } = SetGitIdentitySchema.parse(req.body);
        await setGitIdentity(requireUser(req).id, null, identity);
        return reply.status(204).send();
    });
    app.put('/api/me/git-identities/:projectId', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        const { identity } = SetGitIdentitySchema.parse(req.body);
        await setGitIdentity(requireUser(req).id, projectId, identity);
        return reply.status(204).send();
    });
    app.delete('/api/me/git-identities/:projectId', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        await clearGitIdentity(requireUser(req).id, projectId);
        return reply.status(204).send();
    });

    app.get('/api/admin/runners', async (_req, reply) => {
        return reply.send(await listRunners());
    });

    app.patch('/api/admin/runners/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const patch = UpdateRunnerSchema.parse(req.body);
        return reply.send(await updateRunner(id, patch, requireUser(req).id, req.ip));
    });

    // The Runner page. Checkouts and runs only from projects the viewer can see.
    // `cli_commands`: the install and login line per CLI (F3: one table, on the server).
    app.get('/api/runners/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        return reply.send({ ...(await getRunnerDetail(id, await visibleProjectIds(req), (await viewerOf(req)).id)), cli_commands: CLI_FIX_COMMANDS });
    });

    // A person's own personal runner: labels only. An org admin edits any runner through /api/admin/runners.
    app.patch('/api/runners/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const patch = OwnRunnerLabelsSchema.parse(req.body);
        return reply.send(await updateRunner(id, patch, requireUser(req).id, req.ip));
    });

    // Re-check: the runner answers with a `capabilities` frame, which updates the row.
    app.post('/api/runners/:id/probe', async (req, reply) => {
        const { id } = req.params as { id: string };
        await probeRunner(id);
        return reply.status(202).send({ ok: true });
    });

    app.delete('/api/runners/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const user = requireUser(req);
        await revokeRunner(id, user.id, req.ip);
        return reply.status(204).send();
    });

    // Draining: refused before the upgrade, so the runner retries (through the balancer, on a live replica).
    const notDraining = async (_req: Req, reply: Reply) => {
        if (replicaState() === 'draining') return reply.status(503).send({ error: 'draining' });
    };
    app.websocket('/api/runners/connect', { preCheck: notDraining }, (sock: WebSocket, req: Req) => {
        // The principal hook resolved the runner token; authz admitted only a runner.
        /* v8 ignore next -- unreachable: the authz preHandler refuses any other principal (rule 'runner') before the upgrade */
        if (req.principal?.kind !== 'runner') {
            sock.close(1008, 'runner token required');
            return;
        }
        attachRunnerSocket(sock as never, req.principal.runner);
    });
}
