import { createReadStream, existsSync } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
    ChatApprovalDecisionSchema,
    SendChatMessageSchema,
    SetAssistantDigestSchema,
    SetAssistantMemorySchema,
    SetAssistantSettingsSchema,
    SetSlackAppSchema,
    SetTeamsAppSchema,
} from '@atlas/shared';
import { auditFrom } from '../services/audit.js';
import { requireUser } from '../services/principal.js';
import { conversationsService } from '../services/assistant/conversations.js';
import { attachmentOwnedBy, MAX_ATTACHMENT_BYTES, saveAttachment } from '../services/assistant/attachments.js';
import { getDigest, setDigest } from '../services/assistant/digest.js';
import { getMemory, setMemory } from '../services/assistant/memory.js';
import { clearAssistantKey, getAssistantSettings, NOT_CONFIGURED, setAssistantSettings, testAssistant } from '../services/assistant/settings.js';
import { clearSlackApp, getSlackAppSettings, setSlackApp } from '../services/assistant/slack-send.js';
import { restartSlackInbound } from '../services/assistant/slack.js';
import { fromOrgTenant, handleTeamsActivity, type ITeamsActivity } from '../services/assistant/teams.js';
import { verifyBotToken } from '../services/assistant/teams-auth.js';
import { clearTeamsApp, getTeamsAppSettings, setTeamsApp, teamsApp } from '../services/assistant/teams-send.js';
import { assistantUsage } from '../services/assistant/usage.js';
import { ApiError } from '../utils/errors.js';

// Atlas Assistant (ADR 0050). The org's key is write-only, as Linear's is.
// Conversations are a signed-in person's own: no run, terminal or chat token
// reaches them (authz `user`), so the assistant cannot drive itself.
export async function assistantRoutes(app: FastifyInstance) {
    const auditKey = (req: FastifyRequest, from: boolean, to: boolean) =>
        auditFrom(req, 'org.update', { type: 'org_settings', id: '1' }, { assistant_api_key: { from: from ? 'set' : 'unset', to: to ? 'set' : 'unset' } });

    app.get('/api/admin/assistant', async () => getAssistantSettings());

    app.put('/api/admin/assistant', async (req) => {
        const body = SetAssistantSettingsSchema.parse(req.body);
        const before = await getAssistantSettings();
        const after = await setAssistantSettings(body);
        if (body.api_key) await auditKey(req, before.configured, true);
        return after;
    });

    app.delete('/api/admin/assistant', async (req, reply) => {
        const before = await getAssistantSettings();
        await clearAssistantKey();
        if (before.configured) await auditKey(req, true, false);
        return reply.status(204).send();
    });

    app.post('/api/admin/assistant/test', async () => testAssistant());

    // ADR 0052 — tokens and cost per person per day.
    app.get('/api/admin/assistant/usage', async (req) => {
        const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }).parse(req.query);
        return assistantUsage(days);
    });

    // The org's Slack app (write-only tokens, like the provider key).
    const auditSlack = (req: FastifyRequest, from: boolean, to: boolean) =>
        auditFrom(req, 'org.update', { type: 'org_settings', id: '1' }, { slack_app: { from: from ? 'set' : 'unset', to: to ? 'set' : 'unset' } });

    app.get('/api/admin/assistant/slack', async () => getSlackAppSettings());

    app.put('/api/admin/assistant/slack', async (req) => {
        const body = SetSlackAppSchema.parse(req.body);
        const before = await getSlackAppSettings();
        const after = await setSlackApp(body.bot_token, body.app_token);
        await auditSlack(req, before.configured, true);
        restartSlackInbound(req.log);
        return after;
    });

    app.delete('/api/admin/assistant/slack', async (req, reply) => {
        const before = await getSlackAppSettings();
        await clearSlackApp();
        if (before.configured) await auditSlack(req, true, false);
        restartSlackInbound(req.log);
        return reply.status(204).send();
    });

    // ADR 0055 — the org's Azure Bot for Teams chat (write-only secret).
    const auditTeams = (req: FastifyRequest, from: boolean, to: boolean) =>
        auditFrom(req, 'org.update', { type: 'org_settings', id: '1' }, { teams_app: { from: from ? 'set' : 'unset', to: to ? 'set' : 'unset' } });

    app.get('/api/admin/assistant/teams', async () => getTeamsAppSettings());

    app.put('/api/admin/assistant/teams', async (req) => {
        const body = SetTeamsAppSchema.parse(req.body);
        const before = await getTeamsAppSettings();
        const after = await setTeamsApp(body);
        await auditTeams(req, before.configured, true);
        return after;
    });

    app.delete('/api/admin/assistant/teams', async (req, reply) => {
        const before = await getTeamsAppSettings();
        await clearTeamsApp();
        if (before.configured) await auditTeams(req, true, false);
        return reply.status(204).send();
    });

    // Teams' messaging endpoint: public, but every call must carry a Bot
    // Framework token for our app (teams-auth.ts). Answered at once; the
    // assistant replies through the Bot Connector.
    app.post('/api/teams/messages', async (req, reply) => {
        const bot = await teamsApp();
        if (!bot || !(await getAssistantSettings()).configured) return reply.status(404).send({ error: 'Teams chat is not set up', kind: 'not_found' });
        const activity = (req.body ?? {}) as ITeamsActivity;
        if (!activity.serviceUrl || !(await verifyBotToken(req.headers.authorization, bot.appId, activity.serviceUrl))) {
            return reply.status(401).send({ error: 'Invalid Bot Framework token', kind: 'unauthorized' });
        }
        if (!fromOrgTenant(activity, bot.tenantId)) return reply.status(403).send({ error: 'This activity is from another Teams tenant', kind: 'forbidden' });
        void handleTeamsActivity(bot, activity, req.log);
        return reply.status(200).send({});
    });

    // A person's own memory and morning digest.
    app.get('/api/me/assistant-memory', async (req) => getMemory(requireUser(req).id));
    app.put('/api/me/assistant-memory', async (req) => setMemory(requireUser(req).id, SetAssistantMemorySchema.parse(req.body).body_md));
    app.delete('/api/me/assistant-memory', async (req, reply) => {
        await setMemory(requireUser(req).id, '');
        return reply.status(204).send();
    });
    app.get('/api/me/assistant-digest', async (req) => getDigest(requireUser(req).id));
    app.put('/api/me/assistant-digest', async (req) => setDigest(requireUser(req).id, SetAssistantDigestSchema.parse(req.body)));

    // Another person's conversation is a 404.
    app.addHook('preHandler', async (req, reply) => {
        if (!req.routeOptions.url?.startsWith('/api/chat/conversations/:id')) return;
        const { id } = req.params as { id: string };
        if (!(await conversationsService.isOwnedBy(id, requireUser(req).id))) {
            return reply.status(404).send({ error: 'Conversation not found', kind: 'not_found' });
        }
    });

    app.get('/api/chat/conversations', async (req) => conversationsService.list(requireUser(req).id));

    app.post('/api/chat/conversations', async (req, reply) => reply.status(201).send(await conversationsService.create(requireUser(req).id)));

    app.get('/api/chat/conversations/:id', async (req) => {
        const { id } = req.params as { id: string };
        return conversationsService.get(id);
    });

    app.delete('/api/chat/conversations/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        await conversationsService.remove(id);
        return reply.status(204).send();
    });

    app.post('/api/chat/conversations/:id/messages', async (req, reply) => {
        const { id } = req.params as { id: string };
        const { content, attachment_ids } = SendChatMessageSchema.parse(req.body);
        if (!(await getAssistantSettings()).configured) throw new ApiError('conflict', NOT_CONFIGURED, 409, { code: 'assistant_not_configured' });
        await conversationsService.send(id, requireUser(req).id, content, (err) => req.log.error({ err }, '[assistant] turn failed'), attachment_ids);
        return reply.status(202).send({ ok: true });
    });

    // ADR 0052 — upload one file for the next message; it is sent with attachment_ids.
    app.post('/api/chat/conversations/:id/attachments', async (req, reply) => {
        const { id } = req.params as { id: string };
        type Part = { filename: string; mimetype: string; toBuffer: () => Promise<Buffer> };
        const part = await (req as unknown as { file: (o: unknown) => Promise<Part | undefined> }).file({ limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 } });
        if (!part) throw new ApiError('validation_error', 'No file uploaded', 400);
        const data = await part.toBuffer().catch(() => {
            throw new ApiError('validation_error', 'Files can be at most 10 MB', 400);
        });
        return reply.status(201).send(await saveAttachment(id, part.filename, part.mimetype, data));
    });

    app.get('/api/chat/attachments/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const row = await attachmentOwnedBy(id, requireUser(req).id);
        if (!row || !existsSync(row.path)) return reply.status(404).send({ error: 'Attachment not found', kind: 'not_found' });
        const inline = /^image\/(png|jpeg|gif|webp)$/.test(row.mime_type);
        return reply
            .header('Content-Type', inline ? row.mime_type : 'application/octet-stream')
            .header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.filename)}`)
            .header('X-Content-Type-Options', 'nosniff')
            .header('Cache-Control', 'private, max-age=3600')
            .send(createReadStream(row.path));
    });

    app.post('/api/chat/approvals/:id', async (req) => {
        const { id } = req.params as { id: string };
        const { decision } = ChatApprovalDecisionSchema.parse(req.body);
        return conversationsService.decide(id, requireUser(req).id, decision);
    });
}
