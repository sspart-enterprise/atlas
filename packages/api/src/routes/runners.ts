import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { WebSocket } from '@fastify/websocket';
import { RunnerApproveSchema, RunnerDeviceCodeSchema, RunnerDeviceTokenSchema, UpdateRunnerSchema } from '@atlas/shared';
import { requireOrgAdmin, requireUser } from '../services/principal.js';
import { attachRunnerSocket } from '../services/runner-rpc.js';
import { replicaState } from '../services/replica.js';
import {
    approveDeviceCode,
    connectRequest,
    createDeviceCode,
    listRunners,
    pollDeviceCode,
    revokeRunner,
    updateRunner,
} from '../services/runners.js';
import { ApiError } from '../utils/errors.js';
import { runnerFs } from '../services/runner-local.js';
import { runnerTarball } from '../services/runner-package.js';
import { ATLAS_VERSION } from '../config.js';

// Runner registration, My runners, Admin → Runners and the gateway.
// Access rules live in services/authz-routes.ts.
export async function runnersRoutes(app: FastifyInstance) {
    // `npm i -g <server>/runner/atlas-runner.tgz`. Public — npm sends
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
        const approved = await approveDeviceCode(body.user_code, user.id, body.approve, req.ip ?? null, body.shared ? { labels: body.labels ?? [] } : null);
        if (body.approve && !approved) throw new ApiError('not_found', 'This code is unknown or expired. Run atlas-runner configure again.', 404);
        return reply.send({ approved: Boolean(approved), runner_id: approved?.runner_id ?? null });
    });

    app.get('/api/runners', async (req, reply) => {
        return reply.send(await listRunners({ userId: requireUser(req).id }));
    });

    app.get('/api/admin/runners', async (_req, reply) => {
        return reply.send(await listRunners());
    });

    app.patch('/api/admin/runners/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const patch = UpdateRunnerSchema.parse(req.body);
        return reply.send(await updateRunner(id, patch, requireUser(req).id, req.ip ?? null));
    });

    app.delete('/api/runners/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const user = requireUser(req);
        await revokeRunner(id, user.id, req.ip ?? null);
        return reply.status(204).send();
    });

    // Draining: refused before the upgrade, so the runner retries (through the balancer, on a live replica).
    const notDraining = async (_req: FastifyRequest, reply: FastifyReply) => {
        if (replicaState() === 'draining') return reply.code(503).send({ error: 'draining' });
    };
    app.get('/api/runners/connect', { websocket: true, preHandler: notDraining }, (sock: WebSocket, req: FastifyRequest) => {
        // The principal hook resolved the runner token; authz admitted only a runner.
        /* v8 ignore next -- unreachable: the authz preHandler refuses any other principal (rule 'runner') before the upgrade */
        if (req.principal?.kind !== 'runner') {
            sock.close(1008, 'runner token required');
            return;
        }
        attachRunnerSocket(sock as never, req.principal.runner);
    });
}
