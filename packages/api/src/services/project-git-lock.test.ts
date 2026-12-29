// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { withProjectGitLock } from './project-git-lock.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clients: pg.Client[] = [];

// A session on another "replica": its own connection, outside every pool.
async function rawClient(): Promise<pg.Client> {
    const c = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
    await c.connect();
    clients.push(c);
    return c;
}

afterAll(async () => {
    await Promise.all(clients.map((c) => c.end()));
});

// Workstream #3 — per-project mutex for git operations. Same project
// serializes; different projects run in parallel. In runner mode the lock
// also holds across replicas.

describe('withProjectGitLock', () => {
    it('serializes concurrent calls on the same projectId', async () => {
        const events: string[] = [];
        const task = (label: string, delayMs: number) => async () => {
            events.push(`${label}:start`);
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            events.push(`${label}:end`);
            return label;
        };

        const [a, b, c] = await Promise.all([
            withProjectGitLock('proj-1', task('A', 30)),
            withProjectGitLock('proj-1', task('B', 10)),
            withProjectGitLock('proj-1', task('C', 5)),
        ]);

        expect([a, b, c]).toEqual(['A', 'B', 'C']);
        // Each task's start must directly follow the previous task's end.
        expect(events).toEqual([
            'A:start',
            'A:end',
            'B:start',
            'B:end',
            'C:start',
            'C:end',
        ]);
    });

    it('lets different projectIds run in parallel', async () => {
        const events: string[] = [];
        const task = (label: string, delayMs: number) => async () => {
            events.push(`${label}:start`);
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            events.push(`${label}:end`);
            return label;
        };

        const start = Date.now();
        await Promise.all([
            withProjectGitLock('proj-A', task('A', 30)),
            withProjectGitLock('proj-B', task('B', 30)),
        ]);
        const elapsed = Date.now() - start;

        // Parallel execution: both ~30 ms tasks finish well under 60 ms.
        expect(elapsed).toBeLessThan(55);
        // Both starts happen before either end (interleaved, not serialized).
        const aStart = events.indexOf('A:start');
        const bStart = events.indexOf('B:start');
        const aEnd = events.indexOf('A:end');
        const bEnd = events.indexOf('B:end');
        expect(Math.max(aStart, bStart)).toBeLessThan(Math.min(aEnd, bEnd));
    });

    it('queue survives a rejecting task — next call still runs', async () => {
        const events: string[] = [];

        const first = withProjectGitLock('proj-X', async () => {
            events.push('first:start');
            throw new Error('boom');
        });

        await expect(first).rejects.toThrow('boom');

        const second = await withProjectGitLock('proj-X', async () => {
            events.push('second:ran');
            return 42;
        });

        expect(second).toBe(42);
        expect(events).toEqual(['first:start', 'second:ran']);
    });

    it('returns the wrapped function value (preserves typing)', async () => {
        const result = await withProjectGitLock('proj-T', async () => ({
            opened: true,
            url: 'https://example.com/pr/1',
        }));

        expect(result).toEqual({ opened: true, url: 'https://example.com/pr/1' });
    });

    it('i) in runner mode a git lock waits for another replica; in local mode it does not', async () => {
        const prev = process.env['ATLAS_EXECUTION'];
        const other = await rawClient();
        await other.query(`select pg_advisory_lock(hashtext('atlas:git:p1'))`);
        try {
            process.env['ATLAS_EXECUTION'] = 'local';
            await expect(withProjectGitLock('p1', async () => 'ran')).resolves.toBe('ran');
            process.env['ATLAS_EXECUTION'] = 'runner';
            let ran = false;
            const p = withProjectGitLock('p1', async () => {
                ran = true;
            });
            await sleep(200);
            expect(ran).toBe(false);
            await other.query(`select pg_advisory_unlock(hashtext('atlas:git:p1'))`);
            await p;
            expect(ran).toBe(true);
        } finally {
            process.env['ATLAS_EXECUTION'] = prev;
        }
    });
});
