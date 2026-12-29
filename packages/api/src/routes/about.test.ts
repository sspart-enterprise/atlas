// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { App } from '../http/app.js';
import { readFileSync, readdirSync } from 'node:fs';
import { RUNNER_PROTOCOL_VERSION } from '@atlas/shared';
import { closeTestDb } from '../../tests/_pg-db.js';
import { buildTestApp, ensureTestSession } from '../../tests/_auth.js';

const ROOT_VERSION = (JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

let app: App;

beforeAll(async () => {
    app = await buildTestApp({ logger: false });
    await app.ready();
});
afterEach(() => {
    vi.unstubAllEnvs();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

const about = async () => app.inject({ method: 'GET', url: '/api/about', headers: { cookie: await ensureTestSession('member') } });

describe('GET /api/about', () => {
    it('reports the server build to any signed-in user', async () => {
        vi.stubEnv('ATLAS_BUILD_SHA', 'abc1234');
        vi.stubEnv('ATLAS_BUILD_DATE', '2026-11-10T00:00:00Z');
        const res = await about();
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
            version: ROOT_VERSION,
            commit: 'abc1234',
            build_date: '2026-11-10T00:00:00Z',
            schema_version: expect.stringMatching(/^\d{3}_[a-z_]+$/),
            node_version: process.version,
            runner_version: RUNNER_PROTOCOL_VERSION,
        });
    });

    it('names the latest applied migration without its extension', async () => {
        const { schema_version } = (await about()).json() as { schema_version: string };
        const newest = readdirSync(new URL('../db/migrations/', import.meta.url))
            .filter((f) => /^\d{3}_.*\.sql$/.test(f))
            .sort()
            .at(-1);
        expect(`${schema_version}.sql`).toBe(newest);
    });

    it('answers null commit and build date when the image was built without them', async () => {
        vi.stubEnv('ATLAS_BUILD_SHA', '');
        vi.stubEnv('ATLAS_BUILD_DATE', '');
        const body = (await about()).json() as { commit: unknown; build_date: unknown };
        expect(body.commit).toBeNull();
        expect(body.build_date).toBeNull();
    });
});
