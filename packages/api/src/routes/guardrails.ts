// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { auditFrom } from '../services/audit.js';
import { CreateGuardrailRuleSchema, UpdateGuardrailRuleSchema } from '@atlas/shared';
import { guardrailsService } from '../services/guardrails.js';
import { getOrgSettings } from '../services/org-settings.js';

export async function guardrailsRoutes(app: App) {
    app.get('/api/guardrails', async (_req, reply) => {
        const [rules, settings] = await Promise.all([
            guardrailsService.list(),
            getOrgSettings(),
        ]);
        return reply.send({ rules, published_at: settings.guardrails_published_at });
    });

    app.post('/api/guardrails', async (req, reply) => {
        const body = CreateGuardrailRuleSchema.parse(req.body);
        const created = await guardrailsService.create(body);
        await auditFrom(req, 'guardrail.create', { type: 'guardrail', id: created.id }, { scope: 'global' });
        return reply.status(201).send(created);
    });

    app.patch('/api/guardrails/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const body = UpdateGuardrailRuleSchema.parse(req.body);
        const updated = await guardrailsService.update(id, body);
        if (!updated) return reply.status(404).send({ error: 'Rule not found' });
        await auditFrom(req, 'guardrail.update', { type: 'guardrail', id }, { scope: 'global' });
        return reply.send(updated);
    });

    app.delete('/api/guardrails/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        await guardrailsService.remove(id);
        await auditFrom(req, 'guardrail.delete', { type: 'guardrail', id }, { scope: 'global' });
        return reply.status(204).send();
    });

    app.post('/api/guardrails/save', async (_req, reply) => {
        const publishedAt = await guardrailsService.markSaved();
        return reply.send({ ok: true, published_at: publishedAt });
    });
}
