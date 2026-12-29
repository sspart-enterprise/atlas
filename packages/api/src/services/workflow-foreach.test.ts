// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { blockedSummary, countOf, foreachVerdict, latestChildPerRepo, planForeach, type ForeachChildRow } from './workflow-foreach.js';

const row = (repo_id: string, status: ForeachChildRow['status'], extra: Partial<ForeachChildRow> = {}): ForeachChildRow => ({
    repo_id,
    status,
    result: null,
    started_at: '2026-12-08T10:00:00.000Z',
    ...extra,
});
const targets = [
    { repo_id: 'r1', repo_name: 'one' },
    { repo_id: 'r2', repo_name: 'two' },
    { repo_id: 'r3', repo_name: 'three' },
];

describe('latestChildPerRepo', () => {
    it('keeps the newest child per repo, so a retried repo is judged by its latest run', () => {
        const old = row('r1', 'waiting_for_owner', { started_at: '2026-12-08T10:00:00.000Z' });
        const fresh = row('r1', 'running', { started_at: '2026-12-08T11:00:00.000Z' });
        const other = row('r2', 'completed');
        const latest = latestChildPerRepo([fresh, old, other]);
        expect(latest.get('r1')).toBe(fresh);
        expect(latest.get('r2')).toBe(other);
        expect(latest.size).toBe(2);
    });

    it('ignores rows with no repo', () => {
        expect(latestChildPerRepo([{ ...row('r1', 'running'), repo_id: null }]).size).toBe(0);
    });
});

describe('planForeach', () => {
    it('starts the first max_parallel pending repos in target order', () => {
        const plan = planForeach('loop', targets, new Map(), 2);
        expect(plan.toStart).toEqual(['r1', 'r2']);
        expect(plan.done).toBe(false);
        expect(plan.progress).toEqual({
            node_id: 'loop',
            total: 3,
            pending: 3,
            running: 0,
            needs_attention: 0,
            completed: 0,
            skipped: 0,
            cancelled: 0,
            targets,
        });
    });

    it('fills only the free slots', () => {
        const latest = latestChildPerRepo([row('r1', 'running'), row('r2', 'completed')]);
        const plan = planForeach('loop', targets, latest, 2);
        expect(plan.toStart).toEqual(['r3']);
        expect(plan.progress).toMatchObject({ running: 1, completed: 1, pending: 1 });
    });

    it('starts nothing when every slot is taken', () => {
        const latest = latestChildPerRepo([row('r1', 'running'), row('r2', 'running')]);
        expect(planForeach('loop', targets, latest, 2).toStart).toEqual([]);
    });

    it('is done when nothing is pending or running; parked children free their slot', () => {
        const latest = latestChildPerRepo([
            row('r1', 'waiting_for_owner'),
            row('r2', 'completed', { result: 'skipped' }),
            row('r3', 'cancelled'),
        ]);
        const plan = planForeach('loop', targets, latest, 1);
        expect(plan.done).toBe(true);
        expect(plan.toStart).toEqual([]);
        expect(plan.progress).toMatchObject({ needs_attention: 1, skipped: 1, cancelled: 1, pending: 0, running: 0 });
    });

    it('ignores children of repos that are no longer targets', () => {
        const latest = latestChildPerRepo([row('gone', 'running')]);
        expect(planForeach('loop', targets, latest, 1).toStart).toEqual(['r1']);
    });
});

describe('foreachVerdict', () => {
    const base = planForeach('loop', targets, new Map(), 1).progress;
    it('passes when every repo completed or was skipped', () => {
        expect(foreachVerdict({ ...base, pending: 0, completed: 2, skipped: 1 })).toBe('pass');
    });
    it('fails when one repo needs attention', () => {
        expect(foreachVerdict({ ...base, pending: 0, completed: 2, needs_attention: 1 })).toBe('fail');
    });
    it('fails when one repo was cancelled', () => {
        expect(foreachVerdict({ ...base, pending: 0, completed: 2, cancelled: 1 })).toBe('fail');
    });
});

describe('planForeach pending and free', () => {
    it('lists every pending repo past the free slots, so a pass can skip a blocked one', () => {
        const targets = [1, 2, 3, 4].map((n) => ({ repo_id: `r${n}`, repo_name: `R${n}` }));
        const latest = new Map([['r1', { status: 'running' as const, result: null }]]);
        const plan = planForeach('loop', targets, latest, 2);
        expect(plan).toMatchObject({ toStart: ['r2'], pending: ['r2', 'r3', 'r4'], free: 1 });
    });
});

describe('message helpers', () => {
    it('counts with the right plural', () => {
        expect(countOf(1, 'repo')).toBe('1 repo');
        expect(countOf(0, 'repo')).toBe('0 repos');
        expect(countOf(3, 'run')).toBe('3 runs');
        expect(countOf(2, 'child', 'children')).toBe('2 children');
    });
    it('groups blocked repos by reason, most first', () => {
        expect(blockedSummary(new Map([['missing tool dotnet', 2], ['GitHub CLI not logged in', 3]]))).toBe('3 repos cannot start: GitHub CLI not logged in; 2: missing tool dotnet');
        expect(blockedSummary(new Map([['b', 1], ['a', 1]]))).toBe('1 repo cannot start: a; 1: b');
    });
});
