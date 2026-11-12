import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { publicOrigin } from '../services/principal.js';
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
        if (err instanceof ApiError) return scimError(reply, err.status, err.message, err.status === 409 ? 'uniqueness' : undefined);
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
}
