// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import {
    newJobId,
    getSSEState,
    subscribeSSEState,
    subscribeToEvents,
    type SSEConnectionState,
} from './sse-hub.js';

/**
 * The `window.__sseHub` diagnostic surface. It is the only way a Playwright
 * verification run (or a DevTools session) can check the single-EventSource
 * invariant this module exists for — the browser caps a tab at ~6 SSE
 * connections, and before the hub every hook opened its own. These tests pin
 * the shape and the numbers that surface reports, so a refactor that
 * re-introduces a per-hook EventSource fails here rather than in a flaky
 * browser run.
 */
interface SseHubDiagnostics {
    getSubscriberCount(): number;
    getStateListenerCount(): number;
    getState(): SSEConnectionState;
    getIsConnectionOpen(): boolean;
    getEventsReceived(): number;
    getRecentEventTypes(): string[];
}

function hub(): SseHubDiagnostics {
    const found = (window as Window & { __sseHub?: SseHubDiagnostics }).__sseHub;
    if (!found) throw new Error('window.__sseHub is not exposed');
    return found;
}

// test-setup's afterEach resets the hub's listener sets but deliberately not
// its lifetime event counters, so event-count assertions are relative.
const push = (event: object) =>
    (window as Window & { __pushSse?: (e: object) => void }).__pushSse?.(event);

function fireConnectionError(): void {
    const instances = (window.EventSource as unknown as { _instances: Array<{ onerror: (() => void) | null }> })
        ._instances;
    for (const inst of instances) inst.onerror?.();
}

describe('sse-hub diagnostics', () => {
    it('reports one connection shared by every subscriber, closed by the last', () => {
        expect(hub().getSubscriberCount()).toBe(0);
        expect(hub().getIsConnectionOpen()).toBe(false);

        const offA = subscribeToEvents(() => undefined);
        const offB = subscribeToEvents(() => undefined);
        // Two subscribers, still exactly one EventSource.
        expect(hub().getSubscriberCount()).toBe(2);
        expect(hub().getIsConnectionOpen()).toBe(true);

        offA();
        // The stream must survive while anyone is still listening — closing
        // it here would silently stop live updates for the other subscriber.
        expect(hub().getSubscriberCount()).toBe(1);
        expect(hub().getIsConnectionOpen()).toBe(true);

        offB();
        expect(hub().getSubscriberCount()).toBe(0);
        expect(hub().getIsConnectionOpen()).toBe(false);
    });

    it('ignores a repeated unsubscribe instead of dropping someone else', () => {
        // React 19 StrictMode runs effect cleanups twice; a non-idempotent
        // unsubscribe would take the ref count negative and tear the stream
        // down under the remaining subscriber.
        const offA = subscribeToEvents(() => undefined);
        subscribeToEvents(() => undefined);
        offA();
        offA();
        expect(hub().getSubscriberCount()).toBe(1);
        expect(hub().getIsConnectionOpen()).toBe(true);
    });

    it('reports the connection-state listener count', () => {
        expect(hub().getStateListenerCount()).toBe(0);
        const off = subscribeSSEState(() => undefined);
        expect(hub().getStateListenerCount()).toBe(1);
        off();
        expect(hub().getStateListenerCount()).toBe(0);
    });

    it('reports the same connection state useSSEStatus drives the topbar pill from', () => {
        subscribeToEvents(() => undefined);
        expect(hub().getState()).toBe('connecting');
        expect(hub().getState()).toBe(getSSEState());

        fireConnectionError();
        // EventSource reconnects on its own; the pill has to say so.
        expect(hub().getState()).toBe('reconnecting');
        expect(getSSEState()).toBe('reconnecting');
    });

    it('counts the events it fanned out and names the most recent ones', () => {
        const received: string[] = [];
        subscribeToEvents((e) => received.push(e.type));
        const before = hub().getEventsReceived();

        push({ type: 'agent_run_started', runId: 'r1' });
        push({ type: 'agent_run_finished', runId: 'r1' });

        expect(received).toEqual(['agent_run_started', 'agent_run_finished']);
        expect(hub().getEventsReceived()).toBe(before + 2);
        expect(hub().getRecentEventTypes().slice(-2)).toEqual([
            'agent_run_started',
            'agent_run_finished',
        ]);
    });

    it('keeps the recent-type ring bounded on a long-lived tab', () => {
        // A tab left open all day receives thousands of events; an unbounded
        // array here would be a slow leak in the diagnostic itself.
        subscribeToEvents(() => undefined);
        for (let i = 0; i < 60; i += 1) push({ type: `probe_${i}`, runId: 'r' });
        const recent = hub().getRecentEventTypes();
        expect(recent).toHaveLength(50);
        expect(recent[0]).toBe('probe_10');
        expect(recent.at(-1)).toBe('probe_59');
    });

    it('hands back a copy of the ring, not the live array', () => {
        // The diagnostic is read from a console/Playwright context; letting a
        // caller mutate hub state through the getter would corrupt it.
        subscribeToEvents(() => undefined);
        push({ type: 'agent_run_started', runId: 'r1' });
        const first = hub().getRecentEventTypes();
        first.length = 0;
        expect(hub().getRecentEventTypes().length).toBeGreaterThan(0);
    });
});

describe('newJobId', () => {
    it('is 32 hex chars, fits the API job-id rule, and does not repeat', () => {
        const ids = new Set(Array.from({ length: 50 }, () => newJobId()));
        expect(ids.size).toBe(50);
        for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
    });
});

describe('sse-hub fan-out', () => {
    it('keeps delivering to everyone when one listener throws', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const received: string[] = [];
        const offBad = subscribeToEvents(() => {
            throw new Error('boom');
        });
        const offGood = subscribeToEvents((e) => received.push(e.type));
        push({ type: 'item_updated' });
        expect(received).toEqual(['item_updated']);
        expect(error).toHaveBeenCalledWith('[sse-hub] listener threw; continuing', expect.any(Error));
        offBad();
        offGood();
        error.mockRestore();
    });
});

describe('sse-hub reconnect after a refused stream', () => {
    type Inst = { readyState: number; onopen: (() => void) | null; onerror: (() => void) | null };
    const instances = () => (window.EventSource as unknown as { _instances: Inst[] })._instances;

    it('reopens a stream the browser closed for good (a draining replica answered 503), with backoff', () => {
        vi.useFakeTimers();
        try {
            const off = subscribeToEvents(() => undefined);
            const first = instances()[0];
            first?.onopen?.();
            if (first) first.readyState = 2;
            first?.onerror?.();
            expect(getSSEState()).toBe('reconnecting');
            expect(hub().getIsConnectionOpen()).toBe(false);
            vi.advanceTimersByTime(1_000);
            expect(hub().getIsConnectionOpen()).toBe(true);
            expect(getSSEState()).toBe('reconnecting');
            const second = instances()[instances().length - 1];
            expect(second).not.toBe(first);
            // Refused again: the next try waits twice as long.
            if (second) second.readyState = 2;
            second?.onerror?.();
            vi.advanceTimersByTime(1_000);
            expect(hub().getIsConnectionOpen()).toBe(false);
            vi.advanceTimersByTime(1_000);
            expect(hub().getIsConnectionOpen()).toBe(true);
            instances()[instances().length - 1]?.onopen?.();
            expect(getSSEState()).toBe('open');
            off();
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not reopen after the last subscriber left', () => {
        vi.useFakeTimers();
        try {
            const off = subscribeToEvents(() => undefined);
            const first = instances()[0];
            if (first) first.readyState = 2;
            first?.onerror?.();
            off();
            vi.advanceTimersByTime(60_000);
            expect(hub().getIsConnectionOpen()).toBe(false);
            expect(getSSEState()).toBe('connecting');
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('sse-hub debug logging (VITE_ATLAS_DEBUG_SSE)', () => {
    it('logs open, reconnect and each event when the flag is set', async () => {
        vi.stubEnv('VITE_ATLAS_DEBUG_SSE', '1');
        vi.resetModules();
        const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
        try {
            const fresh = await import('./sse-hub.js');
            const off = fresh.subscribeToEvents(() => {});
            const instances = (window.EventSource as unknown as { _instances: Array<{ onopen: (() => void) | null }> })
                ._instances;
            const source = instances[instances.length - 1];
            source?.onopen?.();
            source?.onopen?.();
            push({ type: 'agent_run_started', runId: 'r9' });
            push({ type: 'item_updated' });
            expect(debug).toHaveBeenCalledWith('[sse-hub]', 'open');
            expect(debug).toHaveBeenCalledWith('[sse-hub]', 'reconnect');
            expect(debug).toHaveBeenCalledWith('[sse-hub]', 'agent_run_started', 'r9', expect.objectContaining({ runId: 'r9' }));
            expect(debug).toHaveBeenCalledWith('[sse-hub]', 'item_updated', '', expect.objectContaining({ type: 'item_updated' }));
            off();
            fresh._resetSseHubForTest();
        } finally {
            debug.mockRestore();
            vi.unstubAllEnvs();
        }
    });
});
