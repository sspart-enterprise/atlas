// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { testExternalNotification } from '../services/external-notifications.js';
import { UpdateEmailSettingsSchema, UpdateOrgSettingsSchema, UpdatePreferencesSchema } from '@atlas/shared';
import { isValidLogLevel } from '../server.js';
import { getOrgSettings, updateOrgSettings } from '../services/org-settings.js';
import { getEmailSettings, loadSmtp, updateEmailSettings } from '../services/email-settings.js';
import { sendTestMail } from '../services/transports/email.js';
import {
    getPreferences,
    revealNotifyToken,
    revealNotifyWebhook,
    updatePreferences,
} from '../services/user-preferences.js';
import { requireOrgAdmin, requireUser } from '../services/principal.js';
import { auditFrom } from '../services/audit.js';
import { ApiError } from '../utils/errors.js';
import { rescheduleWorkflows } from '../services/workflows.js';

export async function settingsRoutes(app: App) {
    // Org settings: everyone reads them, org admins change them.
    app.get('/api/settings', async (_req, reply) => {
        return reply.send(await getOrgSettings());
    });

    app.patch('/api/settings', async (req, reply) => {
        requireOrgAdmin(req);
        const patch = UpdateOrgSettingsSchema.parse(req.body);
        const before = await getOrgSettings();
        const after = await updateOrgSettings(patch);
        const changed: Record<string, { from: string; to: string }> = {};
        for (const key of ['org_name', 'scheduling_timezone'] as const) {
            if (before[key] !== after[key]) changed[key] = { from: before[key], to: after[key] };
        }
        if (Object.keys(changed).length > 0) await auditFrom(req, 'org.update', { type: 'org_settings', id: '1' }, changed);
        // A stored next_run_at was computed on the old clock; re-time it now
        // rather than letting each schedule fire once at the stale hour.
        if (changed['scheduling_timezone']) await rescheduleWorkflows(after.scheduling_timezone);
        return reply.send(after);
    });

    // Admin → Email: the org mail server. The password is write-only
    // (`password_set`); omitting it on PUT keeps the stored one.
    app.get('/api/admin/email', async (req, reply) => {
        requireOrgAdmin(req);
        return reply.send(await getEmailSettings());
    });

    app.put('/api/admin/email', async (req, reply) => {
        const admin = requireOrgAdmin(req);
        const body = UpdateEmailSettingsSchema.parse(req.body);
        return reply.send(await updateEmailSettings(body, { user_id: admin.id, ip: req.ip }));
    });

    // The test mail goes to the admin who clicked, with the saved settings.
    app.post('/api/admin/email/test', async (req, reply) => {
        const admin = requireOrgAdmin(req);
        const smtp = await loadSmtp();
        if (!smtp) throw new ApiError('conflict', 'Save the mail server first', 409);
        const result = await sendTestMail(smtp, admin.email);
        return reply.status(result.ok ? 200 : 400).send(result);
    });

    // Personal preferences: always the caller's own row.
    app.get('/api/me/preferences', async (req, reply) => {
        return reply.send(await getPreferences(requireUser(req).id));
    });

    app.patch('/api/me/preferences', async (req, reply) => {
        const user = requireUser(req);
        return reply.send(await updatePreferences(user.id, UpdatePreferencesSchema.parse(req.body)));
    });

    app.post('/api/me/preferences/notify-test', async (req, reply) => {
        const result = await testExternalNotification(requireUser(req).id);
        return reply.status(result.ok ? 200 : 400).send(result);
    });

    // On-demand reveal of the caller's own channel secrets. GET bodies only
    // carry `notify_token_set` / `notify_webhook_set`; plaintext leaves one
    // value per request, logged as a secret reveal.
    app.post('/api/me/preferences/reveal-token', async (req, reply) => {
        const value = await revealNotifyToken(requireUser(req).id);
        if (value === null) return reply.status(404).send({ error: 'No notification token stored' });
        req.log.info({ tag: 'secret_reveal', scope: 'notify_token' }, 'secret revealed');
        return reply.send({ value });
    });

    app.post('/api/me/preferences/reveal-webhook', async (req, reply) => {
        const value = await revealNotifyWebhook(requireUser(req).id);
        if (value === null) return reply.status(404).send({ error: 'No notification webhook URL stored' });
        req.log.info({ tag: 'secret_reveal', scope: 'notify_webhook' }, 'secret revealed');
        return reply.send({ value });
    });

    // Live log-level flip without a server restart, for an operator or a
    // script (the deployment env itself lives in the container).
    app.post('/api/settings/log-level', async (req, reply) => {
        requireOrgAdmin(req);
        const body = req.body as { level?: unknown };
        const raw = typeof body?.level === 'string' ? body.level.toLowerCase() : '';
        if (!isValidLogLevel(raw)) {
            return reply.status(400).send({
                error: `level must be one of trace|debug|info|warn|error|fatal; got ${JSON.stringify(body?.level)}`,
                kind: 'validation_error',
            });
        }
        process.env['ATLAS_LOG_LEVEL'] = raw;
        applyRuntimeLogLevel(app, raw);
        return reply.send({ level: raw, applied: true });
    });
}

// P6 — flip the running Pino logger's level without a restart. Pino reads
// `.level` on every log call, so the new threshold is honoured starting
// with the next log line. Multi-target transports inherit the change
// automatically because the level check happens before targets fan out.
function applyRuntimeLogLevel(app: App, level: string): void {
    try {
        (app.log as unknown as { level: string }).level = level;
        app.log.info(`[settings] live log level set to ${level}`);
    } catch (err) /* v8 ignore next */ {
        app.log.warn(
            { err },
            `[settings] failed to apply live log level ${level}; restart may be required`,
        );
    }
}
