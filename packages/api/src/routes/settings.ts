import type { FastifyInstance } from 'fastify';
import { testExternalNotification } from '../services/external-notifications.js';
import { envFileService } from '../services/env-file.js';
import { UpdateEnvSchema, UpdateOrgSettingsSchema, UpdatePreferencesSchema } from '@atlas/shared';
import { rm } from 'node:fs/promises';
import { db } from '../db/kysely-client.js';
import { jiraAttachmentsDir } from '../services/jira-sync.js';
import { isValidLogLevel } from '../server.js';
import { getOrgSettings, updateOrgSettings } from '../services/org-settings.js';
import {
    getPreferences,
    revealNotifyToken,
    revealNotifyWebhook,
    updatePreferences,
} from '../services/user-preferences.js';
import { requireOrgAdmin, requireUser } from '../services/principal.js';

// Env keys that must NEVER be writable through the /api/settings/env
// surface. A caller could otherwise swap the deployment secret or public
// origin (ATLAS_MASTER_KEY, ATLAS_PUBLIC_URL) or hijack every subprocess this
// API spawns (PATH, NODE_OPTIONS, LD_PRELOAD, PYTHONPATH). Keep this list
// tight — anything security-load-bearing goes here.
const ENV_WRITE_DENYLIST = new Set([
    'ATLAS_MASTER_KEY',
    'ATLAS_PUBLIC_URL',
    'ATLAS_BIND_HOST',
    'ATLAS_TRUST_PROXY',
    'ATLAS_AI_ENABLED',
    'ATLAS_DATA_DIR',
    'DATABASE_URL',
    'PATH',
    'NODE_OPTIONS',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
    'DYLD_INSERT_LIBRARIES',
    'PYTHONPATH',
    'HOME',
    'USERPROFILE',
    'APPDATA',
]);

export async function settingsRoutes(app: FastifyInstance) {
    // Org settings (spec §8): everyone reads them, org admins change them.
    app.get('/api/settings', async (_req, reply) => {
        return reply.send(await getOrgSettings());
    });

    app.patch('/api/settings', async (req, reply) => {
        requireOrgAdmin(req);
        return reply.send(await updateOrgSettings(UpdateOrgSettingsSchema.parse(req.body)));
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

    // The env file is deployment config: org admins only.
    app.get('/api/settings/env', async (req, reply) => {
        requireOrgAdmin(req);
        return reply.send({ vars: envFileService.read() });
    });

    app.patch('/api/settings/env', async (req, reply) => {
        requireOrgAdmin(req);
        const body = UpdateEnvSchema.parse(req.body);
        // Security: reject keys that would let a caller escalate — swapping
        // ATLAS_MASTER_KEY / ATLAS_PUBLIC_URL, or PATH/NODE_OPTIONS/etc. to
        // hijack any subprocess this server spawns. Zod's
        // UPPER_SNAKE regex is a shape check, not an authorisation check.
        const denied = body.updates.filter((u) => ENV_WRITE_DENYLIST.has(u.key));
        if (denied.length > 0) {
            return reply.status(400).send({
                error: `env keys not writable via API: ${denied.map((d) => d.key).join(', ')}`,
                kind: 'validation_error',
            });
        }
        envFileService.write(body.updates);
        for (const u of body.updates) process.env[u.key] = u.value;
        // P6 — a live ATLAS_LOG_LEVEL edit should take effect on the running
        // logger without a restart. Persist via the env file (so the change
        // survives boot) AND flip the in-memory Pino level so the next log
        // line honours the new threshold. Pino reads `.level` on every log
        // call, so multi-target transports inherit the change without needing
        // to be rebuilt.
        for (const u of body.updates) {
            if (u.key === 'ATLAS_LOG_LEVEL' && isValidLogLevel(u.value)) {
                applyRuntimeLogLevel(app, u.value);
            }
        }
        return reply.send({ vars: envFileService.read() });
    });

    // P6 — live log-level flip without a server restart. Idempotent; PATCH
    // /api/settings/env (above) reuses it when the env edit happens to be the
    // log-level row. The dedicated route is here so a UI control or a script
    // can target it without going through the env-vars surface.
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

    // Wipes the org's work (projects, items, agents, secrets). Users, sessions
    // and the audit log survive: a reset is not a way to erase who did what.
    app.post('/api/settings/reset', async (req, reply) => {
        requireOrgAdmin(req);
        await db.transaction().execute(async (trx) => {
            await trx.deleteFrom('comments').execute();
            await trx.deleteFrom('notifications').execute();
            await trx.deleteFrom('agent_runs').execute();
            // Jira sync state and the Jira token go with the items and credentials;
            // left behind, item-less rows would block those issues from re-importing.
            await trx.deleteFrom('jira_issues').execute();
            await trx.deleteFrom('jira_attachments').execute();
            await trx.deleteFrom('jira_config').execute();
            await trx.deleteFrom('items').execute();
            await trx.deleteFrom('projects').execute();
            await trx.deleteFrom('credentials').execute();
            await trx.deleteFrom('agent_checklists').execute();
            await trx.deleteFrom('agents').execute();
            // Secrets and push devices go too: a reset that clears saved
            // credentials but keeps shared secrets (or keeps pushing to old
            // devices) is not the wipe the Owner confirmed.
            await trx.deleteFrom('environment_secrets').execute();
            await trx.deleteFrom('push_subscriptions').execute();
            await trx
                .updateTable('org_settings')
                .set({ workspace_path: '', updated_at: new Date().toISOString() })
                .where('id', '=', 1)
                .execute();
        });
        await rm(jiraAttachmentsDir(), { recursive: true, force: true });
        return reply.status(200).send({ ok: true });
    });
}

// P6 — flip the running Pino logger's level without a restart. Pino reads
// `.level` on every log call, so the new threshold is honoured starting
// with the next log line. Multi-target transports inherit the change
// automatically because the level check happens before targets fan out.
function applyRuntimeLogLevel(app: FastifyInstance, level: string): void {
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
