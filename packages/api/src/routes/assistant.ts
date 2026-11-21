import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ChatApprovalDecisionSchema, SendChatMessageSchema, SetAssistantSettingsSchema } from '@atlas/shared';
import { auditFrom } from '../services/audit.js';
import { requireUser } from '../services/principal.js';
import { conversationsService } from '../services/assistant/conversations.js';
import { clearAssistantKey, getAssistantSettings, NOT_CONFIGURED, setAssistantSettings, testAssistant } from '../services/assistant/settings.js';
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
        const { content } = SendChatMessageSchema.parse(req.body);
        if (!(await getAssistantSettings()).configured) throw new ApiError('conflict', NOT_CONFIGURED, 409, { code: 'assistant_not_configured' });
        await conversationsService.send(id, requireUser(req).id, content, (err) => req.log.error({ err }, '[assistant] turn failed'));
        return reply.status(202).send({ ok: true });
    });

    app.post('/api/chat/approvals/:id', async (req) => {
        const { id } = req.params as { id: string };
        const { decision } = ChatApprovalDecisionSchema.parse(req.body);
        return conversationsService.decide(id, requireUser(req).id, decision);
    });
}
