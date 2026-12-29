// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, afterAll, vi } from 'vitest';
import type { App } from '../http/app.js';

vi.mock('../routes/events.js', () => ({
    eventsRoutes: async () => {
        /* no-op */
    },
    broadcastSSE: vi.fn(),
}));

// The refresh route's job is classifying what GitHub said, not talking to it.
// Mocking the minting call lets each failure mode be asserted exactly.
const tokens = vi.hoisted(() => ({ refreshCredential: vi.fn(async () => undefined) }));
vi.mock('../services/github-app-tokens.js', () => tokens);

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { addMember, buildTestApp, createTestUser } from '../../tests/_auth.js';
import { insertProject } from '../../tests/_items.js';
import { credentialsService } from '../services/credentials.js';
import { truncateAll, closeTestDb, testDb } from '../../tests/_pg-db.js';

let app: App;

beforeEach(async () => {
    await truncateAll();
    if (!app) {
        app = await buildTestApp({ logger: false });
        await app.ready();
    }
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

const VALID_CREDENTIAL = {
    label: 'My GitHub Token',
    token: 'ghp_1234567890abcdef',
};

describe('GET /api/credentials', () => {
    it('returns 200 with empty array when no credentials', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/credentials' });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual([]);
    });

    it('returns credentials after creating one', async () => {
        await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const res = await app.inject({ method: 'GET', url: '/api/credentials' });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
        expect(body.length).toBe(1);
        expect(body[0]).toMatchObject({ label: 'My GitHub Token' });
        // Token is NOT returned in list (masked / absent)
        expect(body[0].token).toBeUndefined();
    });
});

describe('POST /api/credentials', () => {
    it('creates a credential and returns 201', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        expect(res.statusCode).toBe(201);
        const body = JSON.parse(res.body);
        expect(body).toMatchObject({ label: 'My GitHub Token' });
        expect(body.id).toBeDefined();
    });

    it('keeps the commit identity sent with a new PAT', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: { ...VALID_CREDENTIAL, human_name: 'QA Person', human_email: 'qa@example.com' },
        });
        expect(res.statusCode).toBe(201);
        expect(JSON.parse(res.body)).toMatchObject({
            human_name: 'QA Person',
            human_email: 'qa@example.com',
        });
    });

    it('returns 400 for missing label', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: { token: 'ghp_1234567890abcdef' },
        });
        expect(res.statusCode).toBe(400);
    });

    it('returns 400 for token that is too short (< 8 chars)', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: { label: 'My Token', token: 'short' },
        });
        expect(res.statusCode).toBe(400);
    });

    it('returns 400 for missing token', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: { label: 'My Token' },
        });
        expect(res.statusCode).toBe(400);
    });
});

describe('credential tokens and hosts the server cannot use', () => {
    const CONTROL = 'The token of credential "My GitHub Token" contains a control character (such as a newline); paste it again without one.';

    it('refuses a token with a control character on create and on update, naming the credential', async () => {
        for (const token of ['ghp_1234567890\nabc', 'ghp_1234567890\u007f', 'ghp_1234567890\tabc']) {
            const res = await app.inject({ method: 'POST', url: '/api/credentials', payload: { ...VALID_CREDENTIAL, token } });
            expect(res.statusCode).toBe(400);
            expect(JSON.parse(res.body).error).toBe(CONTROL);
            expect(res.body).not.toContain('1234567890');
        }
        const created = JSON.parse((await app.inject({ method: 'POST', url: '/api/credentials', payload: VALID_CREDENTIAL })).body);
        const patch = await app.inject({ method: 'PATCH', url: `/api/credentials/${created.id}`, payload: { token: 'ghp_rotated\r\nx' } });
        expect(patch.statusCode).toBe(400);
        expect(JSON.parse(patch.body).error).toBe(CONTROL);
        const renamed = await app.inject({ method: 'PATCH', url: `/api/credentials/${created.id}`, payload: { label: 'Renamed', token: 'ghp_rotated\nx' } });
        expect(JSON.parse(renamed.body).error).toBe('The token of credential "Renamed" contains a control character (such as a newline); paste it again without one.');
    });

    it('refuses a Bitbucket Data Center credential while ATLAS_BITBUCKET_DC_HOST is unset', async () => {
        const payload = { ...VALID_CREDENTIAL, label: 'DC', host: 'bitbucket_dc' };
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', '');
        const res = await app.inject({ method: 'POST', url: '/api/credentials', payload });
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error).toBe('Bitbucket Data Center is not configured on this server: set ATLAS_BITBUCKET_DC_HOST and restart, then add the credential.');
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'bitbucket.example.com');
        expect((await app.inject({ method: 'POST', url: '/api/credentials', payload })).statusCode).toBe(201);
        vi.unstubAllEnvs();
    });
});

describe('GET /api/credentials/:id', () => {
    it('returns 200 for an existing credential', async () => {
        const created = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const createdBody = JSON.parse(created.body) as { id: string };
        const res = await app.inject({
            method: 'GET',
            url: `/api/credentials/${createdBody.id}`,
        });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toMatchObject({ id: createdBody.id });
    });

    it('returns 404 for a missing credential', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/credentials/no-such-id',
        });
        expect(res.statusCode).toBe(404);
    });
});

describe('PATCH /api/credentials/:id', () => {
    it('updates a credential label and returns 200', async () => {
        const created = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const { id } = JSON.parse(created.body) as { id: string };
        const res = await app.inject({
            method: 'PATCH',
            url: `/api/credentials/${id}`,
            payload: { label: 'Updated Label' },
        });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toMatchObject({ label: 'Updated Label' });
    });

    it('updates token when patch.token is provided (CRED-TOKEN-1)', async () => {
        // Covers `if (patch.token)` true branch in credentialsService.update
        const created = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const { id } = JSON.parse(created.body) as { id: string };
        const res = await app.inject({
            method: 'PATCH',
            url: `/api/credentials/${id}`,
            payload: { token: 'ghp_new_token_value_xyz' },
        });
        expect(res.statusCode).toBe(200);
    });

    it('returns 404 for a missing credential', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/credentials/no-such-id',
            payload: { label: 'x' },
        });
        expect(res.statusCode).toBe(404);
    });
});

describe('DELETE /api/credentials/:id', () => {
    it('deletes a credential and returns 204', async () => {
        const created = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const { id } = JSON.parse(created.body) as { id: string };
        const res = await app.inject({
            method: 'DELETE',
            url: `/api/credentials/${id}`,
        });
        expect(res.statusCode).toBe(204);
    });

    it('returns 404 for a missing credential', async () => {
        const res = await app.inject({
            method: 'DELETE',
            url: '/api/credentials/no-such-id',
        });
        expect(res.statusCode).toBe(404);
    });

    it('returns 404 on double-delete', async () => {
        const created = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const { id } = JSON.parse(created.body) as { id: string };
        await app.inject({ method: 'DELETE', url: `/api/credentials/${id}` });
        const second = await app.inject({ method: 'DELETE', url: `/api/credentials/${id}` });
        expect(second.statusCode).toBe(404);
    });
});

// Post-audit regression tests: the API layer must strip encrypt-at-rest
// ciphertext (token_encrypted, token_fingerprint) before serialising a
// credential over the wire. The service-level rowToCredential emits it
// for internal decrypt paths; every route handler wraps in
// `stripSecretsForApi` before `reply.send`. Any regression that echoes
// ciphertext into a 200 response defeats the whole encrypt-at-rest boundary.
//
// 2026-09-12: `token_fingerprint` is deliberately NOT stripped. It is the
// masked display string (prefix + dots + last 4) the Credentials table's
// Fingerprint column, the saved-view detail and "Copy fingerprint" all
// render. Nulling it made every one of those blank.
describe('secret stripping on API responses', () => {
    it('GET /api/credentials strips token_encrypted but keeps token_fingerprint', async () => {
        await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const res = await app.inject({ method: 'GET', url: '/api/credentials' });
        const body = JSON.parse(res.body) as Array<{
            token_encrypted: unknown;
            token_fingerprint: unknown;
        }>;
        expect(body[0]?.token_encrypted).toBeNull();
        expect(body[0]?.token_fingerprint).toBe('ghp_••••••••••••••••cdef');
    });

    it('GET /api/credentials/:id strips token_encrypted but keeps token_fingerprint', async () => {
        const created = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const { id } = JSON.parse(created.body) as { id: string };
        const res = await app.inject({ method: 'GET', url: `/api/credentials/${id}` });
        const body = JSON.parse(res.body) as {
            token_encrypted: unknown;
            token_fingerprint: unknown;
        };
        expect(body.token_encrypted).toBeNull();
        expect(body.token_fingerprint).toBe('ghp_••••••••••••••••cdef');
    });

    it('POST /api/credentials strips ciphertext from its 201 response', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        expect(res.statusCode).toBe(201);
        const body = JSON.parse(res.body) as {
            token_encrypted: unknown;
            token_fingerprint: unknown;
        };
        expect(body.token_encrypted).toBeNull();
        expect(body.token_fingerprint).toBe('ghp_••••••••••••••••cdef');
    });

    it('PATCH /api/credentials/:id strips ciphertext on the 200 response even when rotating a token', async () => {
        const created = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const { id } = JSON.parse(created.body) as { id: string };
        const res = await app.inject({
            method: 'PATCH',
            url: `/api/credentials/${id}`,
            payload: { token: 'ghp_rotated_token_xxxxxxx' },
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body) as {
            token_encrypted: unknown;
            token_fingerprint: unknown;
        };
        expect(body.token_encrypted).toBeNull();
        // Rotation re-fingerprints: last 4 of 'ghp_rotated_token_xxxxxxx'.
        expect(body.token_fingerprint).toBe('ghp_••••••••••••••••xxxx');
    });
});

// Regression — 2026-09-12. The Credentials modal's eye icon toggled the
// input `type` over a field that was never hydrated: every read route strips
// the ciphertext and no reveal endpoint existed, so "show" showed nothing.
describe('GET /api/credentials/:id/token', () => {
    it('returns the decrypted PAT', async () => {
        const created = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const { id } = JSON.parse(created.body) as { id: string };

        const res = await app.inject({ method: 'GET', url: `/api/credentials/${id}/token` });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ id, value: VALID_CREDENTIAL.token });
    });

    it('returns 404 for an unknown id', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/credentials/00000000-0000-0000-0000-000000000000/token',
        });
        expect(res.statusCode).toBe(404);
    });
});

// ─── github_app branches ────────────────────────────────────────────────────
//
// A real github_app credential needs a PEM on disk and a live GitHub call, so
// the row is inserted directly and the minting call is mocked. What is under
// test here is the route's own classification logic, which is where the
// security-relevant decision lives: how much of GitHub's reply reaches the
// caller.

async function insertApp(id = 'cred-app-1'): Promise<string> {
    await testDb
        .insertInto('credentials')
        .values({
            id,
            label: 'Bot App',
            host: 'github',
            kind: 'github_app',
            username: 'x-access-token',
            scope: '',
            app_id: 123456,
            // `credentials_kind_fields_check` requires all three for a
            // github_app row — the schema refuses a half-built App credential,
            // which is why this fixture carries a placeholder ciphertext.
            app_private_key_encrypted: 'v1:placeholder-not-a-real-key',
            app_installation_owner: 'acme-org',
        } as never)
        .execute();
    return id;
}

describe('credential kind guards', () => {
    it('refuses to reveal a github_app token — it rotates and is not actionable', async () => {
        const id = await insertApp();
        const res = await app.inject({ method: 'GET', url: `/api/credentials/${id}/token` });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatch(/only pat credentials/i);
    });

    it('refuses to refresh a pat — there is nothing to mint', async () => {
        const created = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: VALID_CREDENTIAL,
        });
        const { id } = JSON.parse(created.body) as { id: string };
        const res = await app.inject({ method: 'POST', url: `/api/credentials/${id}/refresh` });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatch(/only github_app credentials/i);
    });

    it('returns 404 refreshing an unknown credential', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/credentials/00000000-0000-0000-0000-000000000000/refresh',
        });
        expect(res.statusCode).toBe(404);
    });
});

describe('POST /api/credentials/:id/refresh — classifying GitHub failures', () => {
    beforeEach(() => {
        tokens.refreshCredential.mockReset();
        tokens.refreshCredential.mockResolvedValue(undefined as never);
    });

    it('turns a 401 into an actionable 400 about the key and app id', async () => {
        const id = await insertApp();
        tokens.refreshCredential.mockRejectedValueOnce(
            new Error('[github-app-tokens] POST /access_tokens -> 401: {"message":"A JSON web token could not be decoded"}'),
        );
        const res = await app.inject({ method: 'POST', url: `/api/credentials/${id}/refresh` });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatch(/private key and app id/i);
    });

    it('does NOT echo GitHub\'s response body back to the caller', async () => {
        // The body can carry installation topology and rate-limit correlation
        // ids. The route keeps the prefix and the status and drops the rest;
        // this is the assertion that stops a future "improve the error
        // message" change from pasting the whole reply through.
        const id = await insertApp();
        tokens.refreshCredential.mockRejectedValueOnce(
            new Error('[github-app-tokens] GET /installation -> 403: {"message":"SECRET-TOPOLOGY-DETAIL"}'),
        );
        const res = await app.inject({ method: 'POST', url: `/api/credentials/${id}/refresh` });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).not.toMatch(/SECRET-TOPOLOGY-DETAIL/);
    });

    it('turns a 404 into a 400 naming the installation owner as the thing to check', async () => {
        const id = await insertApp();
        tokens.refreshCredential.mockRejectedValueOnce(
            new Error('[github-app-tokens] GET /orgs/acme-org/installation -> 404: {"message":"Not Found"}'),
        );
        const res = await app.inject({ method: 'POST', url: `/api/credentials/${id}/refresh` });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatch(/app_installation_owner/);
    });

    it('re-throws an error carrying no GitHub status rather than mislabelling it 400', async () => {
        // A DNS failure or a bug in our own code is not the Owner's
        // misconfiguration, and calling it one sends them hunting in the
        // wrong place.
        const id = await insertApp();
        tokens.refreshCredential.mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND api.github.com'));
        const res = await app.inject({ method: 'POST', url: `/api/credentials/${id}/refresh` });
        expect(res.statusCode).toBe(500);
    });

    it('returns the refreshed row with ciphertext stripped on success', async () => {
        const id = await insertApp();
        const res = await app.inject({ method: 'POST', url: `/api/credentials/${id}/refresh` });
        expect(res.statusCode).toBe(200);
        const body = res.json() as Record<string, unknown>;
        expect(body.id).toBe(id);
        expect(body.app_private_key_encrypted).toBeUndefined();
        expect(body.token_encrypted).toBeNull();
        expect(tokens.refreshCredential).toHaveBeenCalledWith(id);
    });
});

describe('service credentials are audited, never with the token', () => {
    it('writes credential.create, credential.reveal, credential.update and credential.delete', async () => {
        const created = await app.inject({ method: 'POST', url: '/api/credentials', payload: VALID_CREDENTIAL });
        const id = JSON.parse(created.body).id as string;
        await app.inject({ method: 'GET', url: `/api/credentials/${id}/token` });
        await app.inject({ method: 'PATCH', url: `/api/credentials/${id}`, payload: { label: 'Renamed' } });
        await app.inject({ method: 'DELETE', url: `/api/credentials/${id}` });
        const rows = await testDb.selectFrom('audit_log').select(['action', 'target_id', 'user_id', 'detail']).orderBy('id').execute();
        expect(rows.map((r) => r.action)).toEqual(['credential.create', 'credential.reveal', 'credential.update', 'credential.delete']);
        expect(rows.every((r) => r.target_id === id && r.user_id === 'test-user-admin')).toBe(true);
        expect(JSON.stringify(rows)).not.toContain(VALID_CREDENTIAL.token);
    });
});


describe('POST/PATCH /api/credentials — github_app create and error mapping', () => {
    function botFolder(): string {
        const dir = mkdtempSync(join(tmpdir(), 'atlas-route-bot-'));
        writeFileSync(join(dir, 'app-config.json'), JSON.stringify({ id: 4242, slug: 'route-bot' }));
        const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
        writeFileSync(join(dir, 'k.pem'), pem);
        return dir;
    }

    it('creates a github_app credential, with and without the human identity', async () => {
        const dir = botFolder();
        const withHuman = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: {
                label: 'Bot', kind: 'github_app', bot_info_path: dir, app_installation_owner: 'acme',
                human_name: 'Ada', human_email: 'ada@example.com', human_gh_login: 'ada',
            },
        });
        expect(withHuman.statusCode).toBe(201);
        expect(withHuman.json()).toMatchObject({ kind: 'github_app', app_id: 4242, app_slug: 'route-bot', human_gh_login: 'ada', token_encrypted: null });

        const bare = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: { label: 'Bot 2', kind: 'github_app', bot_info_path: dir, app_installation_owner: 'acme' },
        });
        expect(bare.statusCode).toBe(201);
        expect(bare.json()).toMatchObject({ human_name: null, human_email: null, human_gh_login: null });
    });

    it('answers a bad bot folder with 400', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/credentials',
            payload: { label: 'Bot', kind: 'github_app', bot_info_path: join(tmpdir(), 'atlas-no-such-bot-dir'), app_installation_owner: 'acme' },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatch(/bot info folder not found/);
    });

    it('answers a field that does not fit the kind with 400 on PATCH', async () => {
        const id = JSON.parse((await app.inject({ method: 'POST', url: '/api/credentials', payload: VALID_CREDENTIAL })).body).id;
        const res = await app.inject({ method: 'PATCH', url: `/api/credentials/${id}`, payload: { human_gh_login: 'ada' } });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatch(/human_gh_login/);
    });

    it('lets any other service failure through as a 500', async () => {
        const id = JSON.parse((await app.inject({ method: 'POST', url: '/api/credentials', payload: VALID_CREDENTIAL })).body).id;
        const create = vi.spyOn(credentialsService, 'create').mockRejectedValueOnce(new Error('db down'));
        const update = vi.spyOn(credentialsService, 'update').mockRejectedValueOnce(new Error('db down'));
        try {
            expect((await app.inject({ method: 'POST', url: '/api/credentials', payload: VALID_CREDENTIAL })).statusCode).toBe(500);
            expect((await app.inject({ method: 'PATCH', url: `/api/credentials/${id}`, payload: { label: 'x' } })).statusCode).toBe(500);
        } finally {
            create.mockRestore();
            update.mockRestore();
        }
    });

    it('re-throws a refresh failure that is not even an Error', async () => {
        const id = await insertApp();
        tokens.refreshCredential.mockRejectedValueOnce('boom' as never);
        const res = await app.inject({ method: 'POST', url: `/api/credentials/${id}/refresh` });
        expect(res.statusCode).toBe(500);
    });
});

describe('GET /api/credentials/:id/repos — the Add repo picker', () => {
    beforeEach(async () => {
        await insertProject('p1', 'ATL');
        // Generic git has no list, so no host API is called.
        await testDb
            .insertInto('credentials')
            .values({ id: 'cred-gen', label: 'Gitea', host: 'generic', kind: 'pat', username: 'u', token_encrypted: 'enc', token_fingerprint: 'fp', scope: 'repo', expires_at: null })
            .execute();
    });

    it('a project admin lists; a member is refused; no project_id is a 400', async () => {
        const pa = await createTestUser();
        await addMember('p1', pa.user.id, 'admin');
        const ok = await app.inject({ method: 'GET', url: '/api/credentials/cred-gen/repos?project_id=p1&q=web', headers: { cookie: pa.cookie } });
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toEqual({ supported: false, repos: [] });
        const m = await createTestUser();
        await addMember('p1', m.user.id, 'member');
        expect((await app.inject({ method: 'GET', url: '/api/credentials/cred-gen/repos?project_id=p1', headers: { cookie: m.cookie } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'GET', url: '/api/credentials/cred-gen/repos', headers: { cookie: pa.cookie } })).statusCode).toBe(400);
    });

    it('a project that does not exist is a 404, not a skipped check', async () => {
        const u = await createTestUser();
        const res = await app.inject({ method: 'GET', url: '/api/credentials/cred-gen/repos?project_id=nope', headers: { cookie: u.cookie } });
        expect(res.statusCode).toBe(404);
    });
});
