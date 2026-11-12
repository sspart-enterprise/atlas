import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { ScimGroupSchema, ScimPatchSchema, ScimUserSchema } from '@atlas/shared';
import { publicOrigin } from '../services/principal.js';
import {
    createScimGroup,
    createScimUser,
    deactivateScimUser,
    findScimTeam,
    findScimUser,
    groupChangeFromPatch,
    groupChangeFromResource,
    listScimGroups,
    listScimUsers,
    ScimError,
    scimMembersOf,
    toScimGroup,
    toScimUser,
    unlinkScimGroup,
    updateScimGroup,
    updateScimUser,
    userChangeFromPatch,
    userChangeFromResource,
} from '../services/scim.js';
import { ApiError } from '../utils/errors.js';

// SCIM 2.0 (RFC 7643 / 7644), registered under the prefix `/api/scim/v2` so
// this plugin's error and not-found handlers answer every path below it,
// matched or not (F13). Only a SCIM token opens these routes (authz `'scim'`).

const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';

function send(reply: FastifyReply, status: number, body: unknown): FastifyReply {
    return reply.status(status).type('application/scim+json').send(body);
}

function scimError(reply: FastifyReply, status: number, detail: string, scimType?: string): FastifyReply {
    return send(reply, status, { schemas: [ERROR_SCHEMA], status: String(status), ...(scimType ? { scimType } : {}), detail });
}

const listOf = (resources: unknown[]) => ({
    schemas: [LIST_SCHEMA],
    totalResults: resources.length,
    itemsPerPage: resources.length,
    startIndex: 1,
    Resources: resources,
});

const attr = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    type: 'string',
    multiValued: false,
    required: false,
    caseExact: false,
    mutability: 'readWrite',
    returned: 'default',
    uniqueness: 'none',
    ...extra,
});

// Only what Atlas stores (decision 15): the rest of a SCIM body is ignored.
const SCHEMAS = [
    {
        id: USER_SCHEMA,
        name: 'User',
        description: 'User Account',
        attributes: [
            attr('userName', { required: true, uniqueness: 'server' }),
            attr('displayName'),
            attr('name', {
                type: 'complex',
                subAttributes: [attr('formatted'), attr('givenName'), attr('familyName')],
            }),
            attr('emails', {
                type: 'complex',
                multiValued: true,
                subAttributes: [attr('value'), attr('type'), attr('primary', { type: 'boolean' })],
            }),
            attr('active', { type: 'boolean' }),
        ],
    },
    {
        id: GROUP_SCHEMA,
        name: 'Group',
        description: 'Group',
        attributes: [
            attr('displayName', { required: true }),
            attr('members', {
                type: 'complex',
                multiValued: true,
                subAttributes: [attr('value', { mutability: 'immutable' }), attr('display', { mutability: 'readOnly' })],
            }),
        ],
    },
];

export async function scimRoutes(app: FastifyInstance): Promise<void> {
    app.addContentTypeParser('application/scim+json', { parseAs: 'string' }, app.getDefaultJsonParser('error', 'error'));

    app.setErrorHandler((err, req, reply) => {
        if (err instanceof ZodError) return scimError(reply, 400, err.issues.map((i) => i.message).join('; '), 'invalidValue');
        if (err instanceof ApiError) return scimError(reply, err.status, err.message, err instanceof ScimError ? err.scimType : undefined);
        // Fastify's own (body parse, payload too large): a client error with its status.
        const status = (err as { statusCode?: number }).statusCode;
        if (status && status >= 400 && status < 500) return scimError(reply, status, (err as Error).message);
        req.log.error({ err }, '[scim] unhandled error');
        return scimError(reply, 500, 'Internal server error');
    });

    app.setNotFoundHandler((_req, reply) => scimError(reply, 404, 'Not found'));

    app.get('/ServiceProviderConfig', async (_req, reply) =>
        send(reply, 200, {
            schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
            patch: { supported: true },
            bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
            filter: { supported: true, maxResults: 200 },
            changePassword: { supported: false },
            sort: { supported: false },
            etag: { supported: false },
            authenticationSchemes: [
                {
                    type: 'oauthbearertoken',
                    name: 'OAuth Bearer Token',
                    description: 'A SCIM token from Admin → SSO, sent as Authorization: Bearer',
                    primary: true,
                },
            ],
            meta: { resourceType: 'ServiceProviderConfig', location: `${publicOrigin()}/api/scim/v2/ServiceProviderConfig` },
        }),
    );

    app.get('/ResourceTypes', async (_req, reply) => {
        const base = `${publicOrigin()}/api/scim/v2`;
        return send(
            reply,
            200,
            listOf(
                [
                    { id: 'User', endpoint: '/Users', schema: USER_SCHEMA },
                    { id: 'Group', endpoint: '/Groups', schema: GROUP_SCHEMA },
                ].map((t) => ({
                    schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
                    ...t,
                    name: t.id,
                    meta: { resourceType: 'ResourceType', location: `${base}/ResourceTypes/${t.id}` },
                })),
            ),
        );
    });

    app.get('/Schemas', async (_req, reply) => {
        const base = `${publicOrigin()}/api/scim/v2`;
        return send(
            reply,
            200,
            listOf(
                SCHEMAS.map((s) => ({
                    schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'],
                    ...s,
                    meta: { resourceType: 'Schema', location: `${base}/Schemas/${s.id}` },
                })),
            ),
        );
    });

    // Users. Paging is 1-based (RFC 7644 §3.4.2.4); `count` is capped at 200, as ServiceProviderConfig says.
    app.get('/Users', async (req, reply) => {
        const q = req.query as Record<string, string | undefined>;
        const startIndex = Math.max(1, intParam(q['startIndex'], 1));
        const count = Math.min(200, Math.max(0, intParam(q['count'], 100)));
        const { total, rows } = await listScimUsers(q['filter'], startIndex, count);
        return send(reply, 200, {
            schemas: [LIST_SCHEMA],
            totalResults: total,
            startIndex,
            itemsPerPage: rows.length,
            Resources: rows.map(toScimUser),
        });
    });

    app.get('/Users/:id', async (req, reply) => send(reply, 200, toScimUser(await findScimUser((req.params as { id: string }).id))));

    app.post('/Users', async (req, reply) => {
        const user = toScimUser(await createScimUser(req, userChangeFromResource(ScimUserSchema.parse(req.body))));
        reply.header('location', (user['meta'] as { location: string }).location);
        return send(reply, 201, user);
    });

    app.put('/Users/:id', async (req, reply) => {
        const change = userChangeFromResource(ScimUserSchema.parse(req.body));
        return send(reply, 200, toScimUser(await updateScimUser(req, (req.params as { id: string }).id, change, 'put')));
    });

    app.patch('/Users/:id', async (req, reply) => {
        const change = userChangeFromPatch(ScimPatchSchema.parse(req.body).Operations);
        return send(reply, 200, toScimUser(await updateScimUser(req, (req.params as { id: string }).id, change, 'patch')));
    });

    app.delete('/Users/:id', async (req, reply) => {
        await deactivateScimUser(req, (req.params as { id: string }).id);
        return reply.status(204).send();
    });

    groupRoutes(app);
}

async function groupOut(id: string, withMembers = true): Promise<Record<string, unknown>> {
    const team = await findScimTeam(id);
    return toScimGroup(team, withMembers ? ((await scimMembersOf([id])).get(id) ?? []) : null);
}

const noMembers = (v: string | undefined) => (v ?? '').split(',').some((a) => a.trim().toLowerCase() === 'members');

function groupRoutes(app: FastifyInstance): void {
    app.get('/Groups', async (req, reply) => {
        const q = req.query as Record<string, string | undefined>;
        const startIndex = Math.max(1, intParam(q['startIndex'], 1));
        const count = Math.min(200, Math.max(0, intParam(q['count'], 100)));
        const { total, rows } = await listScimGroups(q['filter'], startIndex, count);
        const members = noMembers(q['excludedAttributes']) ? null : await scimMembersOf(rows.map((r) => r.id));
        return send(reply, 200, {
            schemas: [LIST_SCHEMA],
            totalResults: total,
            startIndex,
            itemsPerPage: rows.length,
            Resources: rows.map((r) => toScimGroup(r, members ? (members.get(r.id) ?? []) : null)),
        });
    });

    app.get('/Groups/:id', async (req, reply) => {
        const q = req.query as Record<string, string | undefined>;
        return send(reply, 200, await groupOut((req.params as { id: string }).id, !noMembers(q['excludedAttributes'])));
    });

    app.post('/Groups', async (req, reply) => {
        const team = await createScimGroup(req, groupChangeFromResource(ScimGroupSchema.parse(req.body)));
        const group = await groupOut(team.id);
        reply.header('location', (group['meta'] as { location: string }).location);
        return send(reply, 201, group);
    });

    app.put('/Groups/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        await updateScimGroup(req, id, groupChangeFromResource(ScimGroupSchema.parse(req.body)));
        return send(reply, 200, await groupOut(id));
    });

    app.patch('/Groups/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        await updateScimGroup(req, id, groupChangeFromPatch(ScimPatchSchema.parse(req.body).Operations));
        return send(reply, 200, await groupOut(id));
    });

    app.delete('/Groups/:id', async (req, reply) => {
        await unlinkScimGroup(req, (req.params as { id: string }).id);
        return reply.status(204).send();
    });
}

const INT_MAX = 2 ** 31 - 1;

/** Clamped to a Postgres integer, so `startIndex=1e30` pages past the end instead of failing the query (a 500). */
function intParam(v: string | undefined, fallback: number): number {
    const n = Number(v);
    if (v === undefined || v === '' || !Number.isFinite(n)) return fallback;
    return Math.min(INT_MAX, Math.max(-INT_MAX, Math.trunc(n)));
}
