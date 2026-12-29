// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import type { RunnerToServer } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { broadcastSSE } from '../routes/events.js';
import { cliSessionScope } from './sse-streams.js';
import { notifyTerminalWaiting, pauseSession, type WebSocketLike } from './cli-session-host.js';
import { pauseOnRunner } from './cli-sessions-remote.js';
import { replicaId } from './replica.js';
import { busBroadcast, onBus } from './replica-bus.js';
import { isRunnerOnline, sendToRunner, terminalHooks } from './runner-rpc.js';

// Terminal relay: a runner-pinned session's PTY lives on the
// user's machine. The browser's WebSocket ends here; each one is a viewer the
// runner knows by id. Keystrokes go up as `pty.input`, bytes come back as
// `pty.data` addressed to viewers, and the runner's `session.status` says
// when the PTY ended (→ paused), went quiet (→ idle notification) or was
// never live for an attaching viewer.
//
// A viewer lives on the replica holding the browser socket, and its id starts
// with that replica's id: the replica holding the runner splits each frame by
// that prefix (`runner-rpc.ts`) and relays the rest over the bus.

interface IViewer {
    sessionId: string;
    runnerId: string;
    ws: WebSocketLike;
}

const viewers = new Map<string, IViewer>();

export function viewerCount(): number {
    return viewers.size;
}

function closeViewer(id: string, notice?: string): void {
    const v = viewers.get(id);
    if (!v) return;
    viewers.delete(id);
    try {
        // Text frames are control envelopes, so a human notice rides a binary frame.
        if (notice) v.ws.send(Buffer.from(notice, 'utf8'));
        v.ws.close();
    } catch {
        /* already gone */
    }
}

/** A browser attached to a runner-pinned session (the owner check already ran). */
export function attachViewer(sessionId: string, runnerId: string, ws: WebSocketLike): void {
    if (!isRunnerOnline(runnerId)) {
        try {
            ws.send(Buffer.from('The runner of this session is offline; reconnect when it is back.\r\n', 'utf8'));
            ws.close();
        } catch {
            /* gone */
        }
        return;
    }
    const id = `${replicaId()}.${randomUUID()}`;
    viewers.set(id, { sessionId, runnerId, ws });
    ws.on('message', (data) => {
        sendToRunner(runnerId, { type: 'pty.input', session_id: sessionId, data: data.toString('utf8') });
    });
    const gone = () => {
        if (viewers.delete(id)) sendToRunner(runnerId, { type: 'pty.detach', session_id: sessionId, viewer: id });
    };
    ws.on('close', gone);
    ws.on('error', gone);
    sendToRunner(runnerId, { type: 'pty.attach', session_id: sessionId, viewer: id });
}

/** Shutdown: this replica's browser terminals reconnect to another replica, and their runners stop sending to them. */
export function closeAllViewers(notice: string): void {
    for (const [id, v] of viewers) {
        sendToRunner(v.runnerId, { type: 'pty.detach', session_id: v.sessionId, viewer: id });
        closeViewer(id, notice);
    }
}

async function markPaused(sessionIds: string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    const now = new Date().toISOString();
    const updated = await db
        .updateTable('cli_sessions')
        .set({ status: 'paused', updated_at: now, last_active_at: now })
        .where('id', 'in', sessionIds)
        .where('status', '=', 'active')
        .returning('id')
        .execute();
    for (const { id } of updated) {
        broadcastSSE({ type: 'cli_session_status', cliSessionId: id, cliSessionStatus: 'paused' }, cliSessionScope(id));
    }
}

function onTerminalMessage(runnerId: string, msg: Extract<RunnerToServer, { type: 'pty.data' | 'session.status' }>): void {
    if (msg.type === 'pty.data') {
        const payload = msg.text ? msg.data : Buffer.from(msg.data, 'base64');
        for (const id of msg.viewers) {
            const v = viewers.get(id);
            if (!v || v.sessionId !== msg.session_id || v.runnerId !== runnerId) continue;
            try {
                v.ws.send(payload);
            } catch {
                /* the close handler cleans up */
            }
        }
        return;
    }
    if (msg.status === 'not_live') {
        if (msg.viewer) closeViewer(msg.viewer, 'session not live; reconnect after Resume\r\n');
        return;
    }
    if (msg.status === 'idle') {
        void notifyTerminalWaiting(msg.session_id).catch(() => undefined);
        return;
    }
    // The PTY ended (the CLI exited, or a pause/stop killed it): like the
    // in-process host, an active row becomes paused so the user can resume.
    for (const [id, v] of viewers) if (v.sessionId === msg.session_id) closeViewer(id);
    void markPaused([msg.session_id]).catch(() => undefined);
}

terminalHooks.message = onTerminalMessage;

// The runner's socket dropped: its viewers cannot be served until it is back.
terminalHooks.drop = (runnerId) => {
    for (const [id, v] of viewers) if (v.runnerId === runnerId) closeViewer(id, '\r\n[atlas-terminal] the runner disconnected; reconnect when it is back\r\n');
};

// `hello.live_sessions`: an active session the runner no longer
// runs (its process restarted) lost its PTY — it becomes paused, as a server
// restart does to in-process sessions.
terminalHooks.hello = async (runnerId, liveSessions) => {
    const rows = await db.selectFrom('cli_sessions').select('id').where('runner_id', '=', runnerId).where('status', '=', 'active').execute();
    await markPaused(rows.map((r) => r.id).filter((id) => !liveSessions.includes(id)));
    // And the reverse: a PTY the runner still runs whose row is no longer active (paused, stopped or
    // deleted while the runner was offline, e.g. its owner deactivated) is stopped now.
    const active = new Set(rows.map((r) => r.id));
    for (const id of liveSessions) if (!active.has(id)) void pauseOnRunner({ id, runner_id: runnerId });
};

const ENDED = '\r\n[atlas-terminal] this account was deactivated\r\n';

/** This replica's share of ending terminals: its in-process PTYs (and their sockets) and its relay viewers. */
function endLocal(sessionIds: readonly string[]): void {
    for (const id of sessionIds) pauseSession(id);
    for (const [id, v] of viewers) {
        if (!sessionIds.includes(v.sessionId)) continue;
        sendToRunner(v.runnerId, { type: 'pty.detach', session_id: v.sessionId, viewer: id });
        closeViewer(id, ENDED);
    }
}

/**
 * Deactivation (F15): the person's live terminals stop now, on every replica.
 * Each row becomes paused, as after a restart: the PTY and every socket on it
 * end, and the checkout stays for an owner who is reactivated.
 */
export async function pauseTerminalsOf(userId: string): Promise<void> {
    const rows = await db
        .selectFrom('cli_sessions')
        .select(['id', 'runner_id'])
        .where('user_id', '=', userId)
        .where('status', '=', 'active')
        .execute();
    if (rows.length === 0) return;
    const ids = rows.map((r) => r.id);
    // Not awaited: the runner's answer can take its job timeout, and the row is paused either way.
    // An offline runner is out of reach now: its hello stops the PTY when it reconnects (below).
    for (const r of rows) if (r.runner_id) void pauseOnRunner({ id: r.id, runner_id: r.runner_id });
    endLocal(ids);
    busBroadcast({ t: 'terminal.end', sessionIds: ids });
    await markPaused(ids);
}

/** Called once from main.ts (not at module load: replica-bus → replica → … → runner-rpc is an import cycle). */
export function registerTerminalBus(): void {
    // The sender is unauthenticated, so the rows decide: only an inactive owner's sessions are ended.
    onBus('terminal.end', async (m) => {
        const asked = Array.isArray(m['sessionIds']) ? (m['sessionIds'] as unknown[]).map(String) : [];
        if (asked.length === 0) return;
        const rows = await db
            .selectFrom('cli_sessions')
            .innerJoin('users', 'users.id', 'cli_sessions.user_id')
            .select('cli_sessions.id')
            .where('cli_sessions.id', 'in', asked)
            .where('users.status', '!=', 'active')
            .execute();
        endLocal(rows.map((r) => r.id));
    });
}
