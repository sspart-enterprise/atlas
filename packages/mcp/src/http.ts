#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The MCP as its own HTTP process, for a stack that restarts it apart from the
// API. Pair it with ATLAS_HOST_MCP=false on that API, and give both the same
// ATLAS_MCP_PORT: the API hands that address to agent runs.
import { loadConfig } from './config.js';
import {
    listenMcp,
    MCP_HTTP_BIND,
    MCP_HTTP_DEFAULT_PORT,
    MCP_HTTP_PATH,
    type IMcpListener,
} from './http-listener.js';

export async function main(): Promise<IMcpListener> {
    const { apiBase, requestTimeoutMs } = loadConfig();
    const port = Number(process.env['ATLAS_MCP_PORT']) || MCP_HTTP_DEFAULT_PORT;
    const listener = await listenMcp({
        apiBase,
        requestTimeoutMs,
        port,
        host: MCP_HTTP_BIND,
        onError: (err, message) => console.error(message, err),
    });
    console.error(
        `[atlas-mcp] listening at http://${MCP_HTTP_BIND}:${port}${MCP_HTTP_PATH} (api base: ${apiBase})`,
    );
    return listener;
}

// Same guard as index.ts: tests import main() without starting it.
/* v8 ignore next 6 */
if (process.env['ATLAS_MCP_TEST_NO_AUTORUN'] !== '1') {
    main().catch((err) => {
        console.error('[atlas-mcp] fatal error:', err);
        process.exit(1);
    });
}
