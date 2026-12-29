// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
const DEFAULT_API_BASE = 'http://127.0.0.1:4001';

export interface IMcpConfig {
    apiBase: string;
    requestTimeoutMs: number;
    /**
     * The agent run's signed run token (Atlas Enterprise), sent as
     * `Authorization: Bearer` on every request. It is the API principal: it
     * pins the agent identity and dies with the run. Empty = no token, and
     * the API answers 401.
     */
    bearerToken: string;
    /**
     * Bound agent identity for THIS MCP process. When the agent-runner spawns
     * a CLI + MCP subshell, it sets `ATLAS_AGENT_ID=<slug>` in the child env.
     * All write operations (change_status, assign, add_comment, add_link)
     * MUST attribute the audit-log entry to this bound id, ignoring any
     * caller-supplied `agent_id`. Empty string means "no bound identity" —
     * the pre-fix behavior where the caller was trusted. Callers should
     * treat empty as "no identity injection" and preserve backward compat.
     */
    boundAgentId: string;
}

export function loadConfig(): IMcpConfig {
    const apiBase = (process.env['ATLAS_API_BASE'] ?? DEFAULT_API_BASE).replace(/\/+$/, '');
    const rawTimeout = process.env['ATLAS_MCP_TIMEOUT_MS'];
    const requestTimeoutMs = rawTimeout ? Math.max(1000, Number(rawTimeout)) : 15_000;
    const bearerToken = (process.env['ATLAS_RUN_TOKEN'] ?? '').trim();
    const boundAgentId = (process.env['ATLAS_AGENT_ID'] ?? '').trim();
    return { apiBase, requestTimeoutMs, bearerToken, boundAgentId };
}
