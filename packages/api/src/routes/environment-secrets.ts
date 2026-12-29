// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { auditFrom, keyDiff } from '../services/audit.js';
import { environmentSecretsService } from '../services/environment-secrets.js';

// 2026-06-10 — Global tier of the two-scope secrets model. Replace-all
// PUT semantics mirror `PUT /api/projects/:id/env` (see projects.ts:406);
// the same UPPER_SNAKE_CASE key regex keeps both tiers compatible with
// the substitution engine's identifier rule.
const KEY_RE = /^[A-Z][A-Z0-9_]*$/;

export async function environmentSecretsRoutes(app: App) {
    // Batch-9 enterprise-secrets read model: metadata-only listing. The
    // plaintext value never crosses the wire on this route; the Owner
    // clicks per-row Reveal in the UI which hits GET
    // /api/environment-secrets/:key/value for a single decrypt.
    app.get('/api/environment-secrets', async (_req, reply) => {
        const vars = await environmentSecretsService.listMetadata();
        return reply.send({ vars });
    });

    // On-demand reveal for a single stored secret. Signed-in org admins
    // only, never a run token (ADR 0036) — matches enterprise secret-store
    // behaviour where reveal is an authenticated + auditable action,
    // not a batch broadcast on every settings-tab render.
    app.get(
        '/api/environment-secrets/:key/value',
        async (req, reply) => {
            const { key } = req.params as { key: string };
            if (!KEY_RE.test(key)) {
                return reply.status(400).send({
                    error: `Invalid key "${key}" — must be UPPER_SNAKE_CASE`,
                    kind: 'validation_error',
                });
            }
            const value = await environmentSecretsService.revealOne(key);
            if (value === null) {
                return reply.status(404).send({ error: 'Secret not found' });
            }
            req.log.info({ tag: 'secret_reveal', scope: 'environment', key }, 'secret revealed');
            await auditFrom(req, 'secret.reveal', { type: 'secret', id: key }, { scope: 'org', key });
            return reply.send({ key, value });
        },
    );

    app.put(
        '/api/environment-secrets',
        async (req, reply) => {
            const raw = req.body as { vars?: unknown };
            if (!raw || !Array.isArray(raw.vars)) {
                return reply
                    .status(400)
                    .send({ error: 'Expected { vars: Array<{key,value}> }' });
            }
            const seen = new Set<string>();
            const next: Array<{ key: string; value: string }> = [];
            for (const item of raw.vars) {
                const v = item as { key?: unknown; value?: unknown };
                if (typeof v.key !== 'string' || typeof v.value !== 'string') {
                    return reply
                        .status(400)
                        .send({ error: 'Each row must have string key and value' });
                }
                if (!KEY_RE.test(v.key)) {
                    return reply
                        .status(400)
                        .send({ error: `Invalid key "${v.key}" — must be UPPER_SNAKE_CASE` });
                }
                if (seen.has(v.key)) {
                    return reply.status(400).send({ error: `Duplicate key "${v.key}"` });
                }
                seen.add(v.key);
                next.push({ key: v.key, value: v.value });
            }
            const before = await environmentSecretsService.list();
            await environmentSecretsService.replaceAll(next);
            await auditFrom(req, 'secret.update', { type: 'secrets', id: 'org' }, { scope: 'org', ...keyDiff(before, next) });
            // Post-write response is also metadata-only — the caller
            // already knows what they just sent; the UI just needs the
            // new updated_at timestamps.
            return reply.send({ vars: await environmentSecretsService.listMetadata() });
        },
    );
}
