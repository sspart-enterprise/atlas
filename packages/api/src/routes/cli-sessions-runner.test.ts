// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The terminal routes in runner mode: every lifecycle step goes
// to the caller's runner, here a fake socket that answers each job.
import type { App } from '../http/app.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, ensureTestSession, TEST_USER_ID } from '../../tests/_auth.js';
import { closeTestDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import { connectFake, makeRunner, makeSharedRunner, type FakeSocket } from '../../tests/_fake-runner.js';
import { resetRunnerGateway } from '../services/runner-rpc.js';

let app: App;
let sock: FakeSocket;
let runnerId: string;
const savedMode = process.env['ATLAS_EXECUTION'];

beforeAll(async () => {
    process.env['ATLAS_EXECUTION'] = 'runner';
    app = await buildTestApp();
});
beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    await ensureTestSession('admin');
    await insertProject('p1', 'ATL', { git_path: '/srv/repos/p1', git_url: 'https://example.test/p1.git' });
    const r = await makeRunner('laptop', TEST_USER_ID.admin);
    runnerId = r.id;
    sock = await connectFake(r);
    sock.reply = (start) => {
        const p = (start.payload ?? {}) as Record<string, unknown>;
        if (start.job_type === 'checkout.prepare') return { cwd: '/w/s', paths: {}, freshly_created: true };
        if (start.job_type === 'git.op') return p['op'] === 'exec' ? { code: 0, stdout_b64: Buffer.from('0').toString('base64') } : {};
        if (p['action'] === 'kill') return { transcript: null };
        return { cwd: '/w/s' };
    };
});
afterEach(() => resetRunnerGateway());
afterAll(async () => {
    process.env['ATLAS_EXECUTION'] = savedMode;
    await app.close();
    await closeTestDb();
});

const actions = () => sock.of('job.start').map((s) => `${s.job_type}:${String((s.payload as Record<string, unknown>)['action'] ?? (s.payload as Record<string, unknown>)['op'] ?? '')}`);

describe('runner-mode terminal routes', () => {
    it('opens a project session on the runner, then pauses, resumes, stops and deletes it there', async () => {
        const created = await app.inject({ method: 'POST', url: '/api/cli/sessions', payload: { project_id: 'p1', cli: 'claude' } });
        expect(created.statusCode).toBe(201);
        const id = created.json().id as string;
        expect(created.json()).toMatchObject({ runner_id: runnerId, status: 'active' });

        expect((await app.inject({ method: 'POST', url: `/api/cli/sessions/${id}/pause` })).json()).toMatchObject({ status: 'paused' });
        expect((await app.inject({ method: 'POST', url: `/api/cli/sessions/${id}/resume` })).json()).toMatchObject({ status: 'active' });
        const stopped = await app.inject({ method: 'POST', url: `/api/cli/sessions/${id}/stop`, payload: { files_to_stage: [], open_pull_request: false } });
        expect(stopped.statusCode).toBe(200);
        expect(stopped.json()).toMatchObject({ pushed: false, session: { status: 'closed' } });
        expect((await app.inject({ method: 'DELETE', url: `/api/cli/sessions/${id}` })).statusCode).toBe(204);
        expect(actions()).toEqual(expect.arrayContaining(['checkout.prepare:', 'terminal:start', 'terminal:pause', 'terminal:resume', 'terminal:kill']));
    });

    it('opens a standalone session on a folder of the runner, with the CLI’s default model', async () => {
        const res = await app.inject({ method: 'POST', url: '/api/cli/sessions/standalone', payload: { folder_path: ' /home/me/proj ', cli: 'claude' } });
        expect(res.statusCode).toBe(201);
        const start = sock.of('job.start').find((s) => s.job_type === 'terminal')!.payload as Record<string, unknown>;
        expect(start).toMatchObject({ folder: '/home/me/proj', checkout: null });
        expect(String(start['model'])).not.toBe('');
    });

    it('answers 409 with no runner online', async () => {
        sock.close();
        const res = await app.inject({ method: 'POST', url: '/api/cli/sessions/standalone', payload: { folder_path: '/x', model: 'm' } });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ details: { code: 'no_runner' } });
    });

    it('d) a terminal cannot be started on a shared runner', async () => {
        const shared = await makeSharedRunner();
        const sharedSock = await connectFake(shared);
        const res = await app.inject({ method: 'POST', url: '/api/cli/sessions/standalone', payload: { folder_path: '/x', runner_id: shared.id, model: 'm' } });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toMatchObject({ error: 'Runner not found' });
        expect(sharedSock.of('job.start')).toEqual([]);
    });
});
