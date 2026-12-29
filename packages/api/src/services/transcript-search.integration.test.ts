// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import type * as CliDialects from './cli-dialects.js';

vi.mock('../routes/events.js', () => ({ broadcastSSE: vi.fn() }));
vi.mock('./external-notifications.js', () => {
    const send = vi.fn().mockResolvedValue(undefined);
    return {
        sendExternalForNotification: send,
        sendExternalForEach: async (rows: Array<{ id: number; message: string }>, key?: string) => { for (const r of rows) await send(r.id, r.message, key); },
        sendExternalNotification: vi.fn().mockResolvedValue(undefined),
    };
});
vi.mock('./web-push.js', () => ({ sendWebPushForNotification: vi.fn().mockResolvedValue(undefined) }));
// Cold-transforming the engine on `notifyStep`'s dynamic import costs seconds; these runs have no step.
vi.mock('./workflow-engine.js', () => ({ onStepFinished: vi.fn().mockResolvedValue(undefined) }));
vi.mock('./cli-dialects.js', async (importOriginal) => {
    const real = await importOriginal<typeof CliDialects>();
    return { ...real, extractSearchText: vi.fn(real.extractSearchText) };
});

import { completeRun, errorRun } from './agent-runner.js';
import { extractSearchText } from './cli-dialects.js';
import { backfillTranscriptSearch, indexRunTranscript } from './transcript-search.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { projectEnvFileService } from './project-env-file.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';

const agentId = 'agent-coder';
const runId = 'r-ts';
const sessionId = 'cs-ts';
let itemId = '';

const body = (col: 'run_id' | 'cli_session_id', id: string) =>
    testDb.selectFrom('transcript_search').select('body').where(col, '=', id).executeTakeFirst();

async function seedRun(id: string, values: { status?: 'in_progress' | 'completed' | 'error'; output_text?: string | null } = {}): Promise<void> {
    await testDb
        .insertInto('agent_runs')
        .values({ id, agent_id: agentId, project_id: 'p1', status: values.status ?? 'in_progress', output_text: values.output_text ?? null })
        .execute();
}

async function seedSession(id: string, transcript: string | null): Promise<void> {
    await testDb
        .insertInto('cli_sessions')
        .values({ id, project_id: 'p1', title: 't', status: 'closed', model: 'm', cli: 'claude', transcript_jsonl: transcript })
        .execute();
}

beforeEach(async () => {
    await truncateAll();
    await testDb.insertInto('users').values({ id: 'notify-admin', email: 'notify-admin@test.atlas', display_name: 'Admin', org_role: 'admin' }).onConflict((oc) => oc.column('id').doNothing()).execute();
    await insertProject('p1', 'ATL');
    await insertAgent({ id: agentId, status: 'active' });
    itemId = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
});

afterAll(closeTestDb);

const SLOW = { timeout: 30_000 };

describe('transcript search index', () => {
    it('a) indexRunTranscript writes the extract and re-indexing replaces it', async () => {
        await seedRun(runId);
        await indexRunTranscript(runId, '[stderr] first', 'claude');
        await indexRunTranscript(runId, '[stderr] second', 'claude');
        expect((await body('run_id', runId))?.body).toBe('[stderr] second');
    });

    it('a2) never throws: a run that does not exist is logged and skipped', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await expect(indexRunTranscript('r-missing', 'text', 'claude')).resolves.toBeUndefined();
        expect(warn.mock.calls.flat().join(' ')).toContain('r-missing');
        warn.mockRestore();
    });

    it('b) completeRun and the error path both index what they stored', SLOW, async () => {
        await seedRun(runId);
        await completeRun(runId, agentId, 'task', itemId, '[stderr] token=***');
        expect((await body('run_id', runId))?.body).toContain('token=***');

        await seedRun('r-err');
        await errorRun('r-err', agentId, null, null, 'spawn claude ENOENT');
        expect((await body('run_id', 'r-err'))?.body).toContain('ENOENT');
    });

    it("b2) the error path masks the project's secrets in the message it stores and indexes", SLOW, async () => {
        await projectEnvFileService.dbUpsert('p1', [{ key: 'DB_PASS', value: 'hunter2-secret' }]);
        await testDb.insertInto('agent_runs').values({ id: 'r-sec', agent_id: agentId, project_id: null, item_id: itemId, status: 'in_progress' }).execute();
        await errorRun('r-sec', agentId, 'task', itemId, 'connect failed: password hunter2-secret rejected');
        const run = await testDb.selectFrom('agent_runs').select('output_text').where('id', '=', 'r-sec').executeTakeFirstOrThrow();
        expect(run.output_text).toContain('password *** rejected');
        expect(run.output_text).not.toContain('hunter2-secret');
        expect((await body('run_id', 'r-sec'))?.body).not.toContain('hunter2-secret');
    });

    it("b3) completion parses with the run's own CLI, not the agent's current one", SLOW, async () => {
        await testDb.insertInto('agent_runs').values({ id: 'r-cdx', agent_id: agentId, project_id: 'p1', status: 'in_progress', cli: 'codex' }).execute();
        const codex = '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"pelican report ready"}}';
        await completeRun('r-cdx', agentId, 'task', itemId, codex);
        expect((await body('run_id', 'r-cdx'))?.body).toContain('pelican report ready');
        await testDb.insertInto('agent_runs').values({ id: 'r-cdx2', agent_id: agentId, project_id: 'p1', status: 'in_progress', cli: 'codex' }).execute();
        await errorRun('r-cdx2', agentId, null, null, `CLI exited with code 1\n\n${codex}`);
        expect((await body('run_id', 'r-cdx2'))?.body).toContain('pelican report ready');
    });

    it('c) a 5 MB single-token transcript does not fail the run', SLOW, async () => {
        await seedRun(runId);
        await completeRun(runId, agentId, 'task', itemId, 'x'.repeat(5_000_000));
        const run = await testDb.selectFrom('agent_runs').select('status').where('id', '=', runId).executeTakeFirstOrThrow();
        expect(run.status).toBe('completed');
        expect(await body('run_id', runId)).toBeDefined();
    });

    it('d) deleting the run or the session deletes its row', async () => {
        await seedRun(runId);
        await seedSession(sessionId, '[stderr] hello');
        await indexRunTranscript(runId, '[stderr] hello', 'claude');
        await backfillTranscriptSearch();
        expect(await testDb.selectFrom('transcript_search').selectAll().execute()).toHaveLength(2);
        await testDb.deleteFrom('agent_runs').where('id', '=', runId).execute();
        await testDb.deleteFrom('cli_sessions').where('id', '=', sessionId).execute();
        expect(await testDb.selectFrom('transcript_search').selectAll().execute()).toEqual([]);
    });

    it('e) backfill is idempotent and safe to run twice at once', async () => {
        await seedRun('r-1', { status: 'completed', output_text: '[stderr] one' });
        await seedRun('r-2', { status: 'error', output_text: '[ERROR] two' });
        // An empty extract still gets a row, so it is not picked again.
        await seedRun('r-3', { status: 'completed', output_text: '   ' });
        await seedRun('r-live', { status: 'in_progress', output_text: '[stderr] streaming' });
        await seedSession(sessionId, '{"type":"user","message":{"content":"hello"}}');
        const [a, b] = await Promise.all([backfillTranscriptSearch(), backfillTranscriptSearch()]);
        expect(await backfillTranscriptSearch()).toEqual({ written: 0, more: false });
        const rows = await testDb.selectFrom('transcript_search').select(['run_id', 'cli_session_id', 'body']).execute();
        expect(rows).toHaveLength(4);
        expect(rows.some((r) => r.run_id === 'r-live')).toBe(false);
        expect(rows.find((r) => r.run_id === 'r-3')?.body).toBe('');
        expect(rows.find((r) => r.cli_session_id === sessionId)?.body).toContain('hello');
        expect(a.written + b.written).toBeGreaterThanOrEqual(4);
    });

    it('e2) backfill works through the backlog in batches', async () => {
        for (const id of ['r-1', 'r-2', 'r-3']) await seedRun(id, { status: 'completed', output_text: `[stderr] ${id}` });
        expect(await backfillTranscriptSearch(2)).toEqual({ written: 2, more: true });
        expect(await backfillTranscriptSearch(2)).toEqual({ written: 1, more: false });
        expect(await backfillTranscriptSearch(2)).toEqual({ written: 0, more: false });
    });

    it('e2b) a backfill whose every insert fails reports no more, so the boot loop ends', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        for (const id of ['r-1', 'r-2']) await seedRun(id, { status: 'completed', output_text: `[stderr] ${id}` });
        await sql`create function ts_fail() returns trigger language plpgsql as $$ begin raise exception 'insert refused'; end $$`.execute(testDb);
        await sql`create trigger ts_fail before insert on transcript_search for each row execute function ts_fail()`.execute(testDb);
        try {
            expect(await backfillTranscriptSearch(2)).toEqual({ written: 0, more: false });
        } finally {
            await sql`drop trigger ts_fail on transcript_search`.execute(testDb);
            await sql`drop function ts_fail()`.execute(testDb);
            warn.mockRestore();
        }
    });

    it('e3) a transcript that cannot be extracted is indexed empty and the backlog still drains', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        for (const id of ['r-1', 'r-2', 'r-3']) await seedRun(id, { status: 'completed', output_text: `[stderr] ${id}` });
        vi.mocked(extractSearchText).mockImplementation(() => {
            throw new Error('parser blew up');
        });
        try {
            expect(await backfillTranscriptSearch(2)).toEqual({ written: 2, more: true });
            expect(await backfillTranscriptSearch(2)).toEqual({ written: 1, more: false });
        } finally {
            vi.mocked(extractSearchText).mockRestore();
            warn.mockRestore();
        }
        const rows = await testDb.selectFrom('transcript_search').select('body').execute();
        expect(rows.map((r) => r.body)).toEqual(['', '', '']);
    });

    it('e4) a JSON-escaped NUL in a transcript is dropped, not a failed index write', async () => {
        await seedRun('r-nul', { status: 'completed', output_text: '{"type":"result","result":"a\\u0000b"}' });
        await backfillTranscriptSearch();
        expect((await body('run_id', 'r-nul'))?.body).toContain('ab');
    });
});
