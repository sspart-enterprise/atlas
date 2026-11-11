import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import { TEST_ORIGIN, addMember, createTestUser } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { broadcastSSE } from './events.js';
import { refreshStreamScopes, runScope } from '../services/sse-streams.js';

// A member receives the project's events, a non-member none;
// a user-scoped event reaches only that user; an unscoped one only admins.

let app: FastifyInstance;
let base: string;

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

function listen(cookie: string): Promise<{ received: string[]; close: () => void }> {
    return new Promise((resolve, reject) => {
        const received: string[] = [];
        const req = http.get(`${base}/api/events`, { headers: { cookie, origin: TEST_ORIGIN } }, (res) => {
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => {
                for (const line of chunk.split('\n')) if (line.startsWith('data: ')) received.push(line.slice(6));
                if (chunk.includes(': connected')) resolve({ received, close: () => req.destroy() });
            });
        });
        req.on('error', (err) => {
            if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
        });
    });
}

const settle = () => new Promise((r) => setTimeout(r, 150));

describe('SSE scope', () => {
    it('sends a project event to members and org admins only', async () => {
        await insertProject('p1', 'PRO');
        const member = await createTestUser();
        const outsider = await createTestUser();
        const admin = await createTestUser({ org_role: 'admin' });
        await addMember('p1', member.user.id, 'viewer');
        const [m, o, a] = await Promise.all([listen(member.cookie), listen(outsider.cookie), listen(admin.cookie)]);
        broadcastSSE({ type: 'counts_changed', issueId: 'PRO-1' }, { projectId: 'p1' });
        await settle();
        expect(m.received.some((e) => e.includes('PRO-1'))).toBe(true);
        expect(a.received.some((e) => e.includes('PRO-1'))).toBe(true);
        expect(o.received).toEqual([]);
        [m, o, a].forEach((s) => s.close());
    });

    it('sends a user event to that user, and an admins event to admins', async () => {
        const one = await createTestUser();
        const two = await createTestUser();
        const admin = await createTestUser({ org_role: 'admin' });
        const [s1, s2, sa] = await Promise.all([listen(one.cookie), listen(two.cookie), listen(admin.cookie)]);
        broadcastSSE({ type: 'notification_created', notificationId: 7 }, { userId: one.user.id });
        broadcastSSE({ type: 'counts_changed', issueId: 'ADMINS' }, 'admins');
        await settle();
        expect(s1.received.some((e) => e.includes('"notificationId":7'))).toBe(true);
        expect(s2.received).toEqual([]);
        expect(sa.received.some((e) => e.includes('ADMINS'))).toBe(true);
        expect(s1.received.some((e) => e.includes('ADMINS'))).toBe(false);
        [s1, s2, sa].forEach((s) => s.close());
    });

    it('starts sending project events once someone joins the project', async () => {
        await insertProject('p1', 'PRO');
        const joiner = await createTestUser();
        const s = await listen(joiner.cookie);
        broadcastSSE({ type: 'counts_changed', issueId: 'BEFORE' }, { projectId: 'p1' });
        await addMember('p1', joiner.user.id, 'member');
        await refreshStreamScopes(joiner.user.id);
        broadcastSSE({ type: 'counts_changed', issueId: 'AFTER' }, { projectId: 'p1' });
        await settle();
        expect(s.received.some((e) => e.includes('BEFORE'))).toBe(false);
        expect(s.received.some((e) => e.includes('AFTER'))).toBe(true);
        s.close();
    });

    it("sends a workflow step's live output to its Task's project, not the org", async () => {
        await insertProject('p1', 'PRA');
        await insertProject('p2', 'PRB');
        await insertAgent({ id: 'ag' });
        const task = await insertItem({ type: 'task', project_id: 'p2' });
        // Workflow steps on an item store no project of their own.
        await testDb.insertInto('agent_runs').values({ id: 'step', agent_id: 'ag', project_id: null, item_id: task, status: 'in_progress' }).execute();
        const p1 = await createTestUser();
        const p2 = await createTestUser();
        await addMember('p1', p1.user.id, 'member');
        await addMember('p2', p2.user.id, 'viewer');
        const [s1, s2] = await Promise.all([listen(p1.cookie), listen(p2.cookie)]);
        broadcastSSE({ type: 'counts_changed', issueId: 'LIVE' }, runScope('step'));
        await settle();
        expect(s2.received.some((e) => e.includes('LIVE'))).toBe(true);
        expect(s1.received).toEqual([]);
        [s1, s2].forEach((s) => s.close());
    });
});
