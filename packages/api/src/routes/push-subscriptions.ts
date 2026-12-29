// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { z } from 'zod';
import { db } from '../db/kysely-client.js';
import { getVapidPublicKey, sendTestPush } from '../services/web-push.js';
import { sql } from 'kysely';
import { requireUser } from '../services/principal.js';

const SubscribeSchema = z.object({
    endpoint: z.string().url(),
    p256dh: z.string().min(1),
    auth: z.string().min(1),
    userAgent: z.string().max(512).optional(),
});

const UnsubscribeSchema = z.object({
    endpoint: z.string().url(),
});

export async function pushSubscriptionsRoutes(app: App) {
    // Any signed-in reader (`org_read`): the browser fetches this BEFORE it
    // can call subscribe(). The VAPID public key is public by design.
    app.get('/api/push-subscriptions/vapid-public-key', async (_req, reply) => {
        return reply.send({ publicKey: await getVapidPublicKey() });
    });

    app.post('/api/push-subscriptions/subscribe', async (req, reply) => {
        const body = SubscribeSchema.parse(req.body);
        // Upsert on endpoint — re-subscribing the same browser shouldn't
        // create a duplicate row. Refresh last_seen_at so a future "purge
        // stale subs" job can spot abandoned browsers.
        await db
            .insertInto('push_subscriptions')
            .values({
                user_id: requireUser(req).id,
                endpoint: body.endpoint,
                p256dh: body.p256dh,
                auth: body.auth,
                user_agent: body.userAgent ?? null,
            })
            .onConflict((oc) =>
                // The same browser re-subscribing under another sign-in moves to that user.
                oc.column('endpoint').doUpdateSet({
                    user_id: requireUser(req).id,
                    p256dh: body.p256dh,
                    auth: body.auth,
                    user_agent: body.userAgent ?? null,
                    last_seen_at: sql`now()`,
                }),
            )
            .execute();
        return reply.status(201).send({ ok: true });
    });

    app.post('/api/push-subscriptions/unsubscribe', async (req, reply) => {
        const body = UnsubscribeSchema.parse(req.body);
        await db
            .deleteFrom('push_subscriptions')
            .where('endpoint', '=', body.endpoint)
            .where('user_id', '=', requireUser(req).id)
            .execute();
        return reply.status(204).send();
    });

    app.post('/api/push-subscriptions/test', async (req, reply) => {
        const result = await sendTestPush(requireUser(req).id);
        return reply.send(result);
    });
}
