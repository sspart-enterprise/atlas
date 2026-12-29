// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App, Req } from '../http/app.js';
import { z } from 'zod';
import { CreateLogSinkSchema, LogSinkDeadLetterActionSchema, UpdateLogSinkSchema } from '@atlas/shared';
import { sendTestEvent } from '../services/log-sink-drain.js';
import {
    actOnDeadLetters,
    createLogSink,
    deleteLogSink,
    listDeadLetters,
    listLogSinks,
    updateLogSink,
    type Actor,
} from '../services/log-sinks.js';
import { requireOrgAdmin } from '../services/principal.js';

// Admin → Audit → Log streaming (ADR 0045). Access rules live in services/authz-routes.ts;
// every write is a signed-in org admin's, never a run's.
const actor = (req: Req): Actor => ({ user_id: requireOrgAdmin(req).id, ip: req.ip });
const idOf = (req: Req) => (req.params as { id: string }).id;
// An audit id (bigint): the last one of the previous page.
const DeadLetterQuerySchema = z.object({ after: z.string().regex(/^\d{1,18}$/).optional() });

export async function logSinksRoutes(app: App) {
    app.get('/api/admin/log-sinks', async (_req, reply) => reply.send(await listLogSinks()));

    app.post('/api/admin/log-sinks', async (req, reply) => {
        const body = CreateLogSinkSchema.parse(req.body);
        return reply.status(201).send(await createLogSink(body, actor(req)));
    });

    app.patch('/api/admin/log-sinks/:id', async (req, reply) => {
        const body = UpdateLogSinkSchema.parse(req.body);
        return reply.send(await updateLogSink(idOf(req), body, actor(req)));
    });

    app.delete('/api/admin/log-sinks/:id', async (req, reply) => {
        await deleteLogSink(idOf(req), actor(req));
        return reply.status(204).send();
    });

    app.post('/api/admin/log-sinks/:id/test', async (req, reply) => reply.send(await sendTestEvent(idOf(req), actor(req))));

    app.get('/api/admin/log-sinks/:id/dead-letters', async (req, reply) => {
        const { after } = DeadLetterQuerySchema.parse(req.query ?? {});
        return reply.send(await listDeadLetters(idOf(req), after));
    });

    app.post('/api/admin/log-sinks/:id/dead-letters', async (req, reply) => {
        const { action } = LogSinkDeadLetterActionSchema.parse(req.body);
        return reply.send(await actOnDeadLetters(idOf(req), action, actor(req)));
    });
}
