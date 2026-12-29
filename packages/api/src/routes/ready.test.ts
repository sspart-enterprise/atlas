// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../http/app.js';
import { closeTestDb } from '../../tests/_pg-db.js';
import { buildApp } from '../server.js';
import { replicaId, setReplicaState } from '../services/replica.js';
import { startBus, stopBus } from '../services/replica-bus.js';

let app: App;

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
    await startBus();
});
afterAll(async () => {
    await stopBus();
    await app.close();
    await closeTestDb();
});

describe('GET /api/ready', () => {
    it('h) is 503 while starting, 200 when ready, 503 while draining, and needs no session', async () => {
        const starting = await app.inject({ method: 'GET', url: '/api/ready' });
        expect(starting.statusCode).toBe(503);
        expect(starting.json()).toEqual({ status: 'starting', replica: replicaId() });
        setReplicaState('ready');
        const ok = await app.inject({ method: 'GET', url: '/api/ready' });
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toEqual({ status: 'ready', replica: replicaId() });
        setReplicaState('draining');
        const draining = await app.inject({ method: 'GET', url: '/api/ready' });
        expect(draining.statusCode).toBe(503);
        expect(draining.json()).toEqual({ status: 'draining', replica: replicaId() });
    });

    it('is 503 when the bus is not connected', async () => {
        setReplicaState('ready');
        await stopBus();
        const res = await app.inject({ method: 'GET', url: '/api/ready' });
        expect(res.statusCode).toBe(503);
        expect(res.json()).toEqual({ status: 'unavailable', replica: replicaId() });
    });
});
