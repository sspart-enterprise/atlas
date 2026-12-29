// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// HTTP MCP host — binds the Atlas MCP to a fixed loopback port (4500)
// so that ~/.claude.json carries ONE `atlas` entry (`url:
// http://127.0.0.1:4500/mcp`) that always routes to whichever local
// stack (dev or prod) is currently running.
//
// First-boot-wins: if the second stack starts while the first is still
// up, the EADDRINUSE on port 4500 is caught and the second instance
// runs API-only (web UI + /api/* still work; just no MCP). The user
// stops the running stack to hand MCP over to the other.
//
// Opt-out: set ATLAS_HOST_MCP=false to skip binding entirely on a
// given instance (useful when running headless or testing, or when the MCP
// runs as its own process: packages/mcp/src/http.ts).
//
// ATLAS_MCP_PORT moves the listener off 4500 for a second stack that must
// own its own MCP (e.g. a test stack whose item-attached agent runs have
// to reach its own database). Those runs get the port through
// `--mcp-config`; runs that use the Owner's ~/.claude.json still hit 4500.

import {
    listenMcp,
    MCP_HTTP_BIND,
    MCP_HTTP_DEFAULT_PORT,
    MCP_HTTP_PATH,
    type IMcpListener,
} from '@atlas/mcp/http-listener';
import type { Logger } from '../http/app.js';

const MCP_HOST_PORT = Number(process.env['ATLAS_MCP_PORT']) || MCP_HTTP_DEFAULT_PORT;

/** Where every local Claude client reaches the Atlas MCP (agent runs pass it via `--mcp-config`). */
export const ATLAS_MCP_URL = `http://${MCP_HTTP_BIND}:${MCP_HOST_PORT}${MCP_HTTP_PATH}`;

export interface IStartMcpHostOptions {
    apiBase: string;
    log: Logger;
    port?: number;
    host?: string;
}

export type IMcpHostHandle = IMcpListener;

export async function startMcpHost(opts: IStartMcpHostOptions): Promise<IMcpHostHandle | null> {
    if (process.env['ATLAS_HOST_MCP']?.toLowerCase() === 'false') {
        opts.log.info('[mcp] ATLAS_HOST_MCP=false — MCP listener disabled for this stack');
        return null;
    }

    const port = opts.port ?? MCP_HOST_PORT;
    const host = opts.host ?? MCP_HTTP_BIND;

    try {
        const handle = await listenMcp({
            apiBase: opts.apiBase,
            requestTimeoutMs: 15_000,
            port,
            host,
            onError: (err, message) => opts.log.error({ err }, message),
        });
        opts.log.info(
            `[mcp] listener bound at http://${host}:${port}${MCP_HTTP_PATH} (apiBase=${opts.apiBase})`,
        );
        return handle;
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
            opts.log.warn(
                `[mcp] port ${port} in use — running API-only; MCP is owned by the other stack`,
            );
        } else {
            opts.log.error({ err }, '[mcp] failed to bind listener');
        }
        return null;
    }
}

export async function stopMcpHost(handle: IMcpHostHandle | null): Promise<void> {
    if (!handle) return;
    await new Promise<void>((resolve) => {
        handle.server.close(() => resolve());
    });
    await handle.mcp.close();
}
