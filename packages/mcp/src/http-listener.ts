// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The HTTP listener in front of ./http-handler.ts, shared by the API's
// in-process host (packages/api/src/plugins/mcp-host.ts) and the standalone
// process (./http.ts).

import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createHttpMcpHandler, type IHttpMcpHost } from './http-handler.js';

export const MCP_HTTP_BIND = '127.0.0.1';
export const MCP_HTTP_DEFAULT_PORT = 4500;
export const MCP_HTTP_PATH = '/mcp';

export interface IListenMcpOptions {
    apiBase: string;
    requestTimeoutMs: number;
    port: number;
    host: string;
    onError: (err: unknown, message: string) => void;
}

export interface IMcpListener {
    server: HttpServer;
    mcp: IHttpMcpHost;
}

/** Rejects when the port cannot be bound; the caller decides what that means. */
export async function listenMcp(opts: IListenMcpOptions): Promise<IMcpListener> {
    const mcp = await createHttpMcpHandler({
        apiBase: opts.apiBase,
        // Per request: http-handler takes each run's token from its Authorization header.
        bearerToken: '',
        requestTimeoutMs: opts.requestTimeoutMs,
        // There is no bound agent identity here, and
        // there cannot be one — this single listener serves every agent.
        //
        // This comment used to claim each spawned CLI carries its own
        // ATLAS_AGENT_ID. It does not: nothing in the repo sets that var
        // (agent-runner's childEnv is gitInvokeEnv + ollamaEnv only), and it
        // would not help if it did, because the tool handler runs in THIS
        // process, not in the child. So `resolveAgentId` falls back to an
        // optional tool argument the model may omit — which is how agent
        // comments ended up with a null agent_id and rendered as the literal
        // "Agent". `commentsService.create` now resolves the author from the
        // item's live run instead of trusting the caller (see
        // .agents/data-model.md → IComment).
        boundAgentId: '',
    });

    const httpServer = createHttpServer((req, res) => {
        const [pathOnly] = String(req.url).split('?', 1);
        if (pathOnly !== MCP_HTTP_PATH) {
            res.statusCode = 404;
            res.end('not found');
            return;
        }
        const { method } = req;
        if (method !== 'POST' && method !== 'GET' && method !== 'DELETE') {
            res.statusCode = 405;
            res.setHeader('allow', 'GET, POST, DELETE');
            res.end();
            return;
        }
        if (method === 'POST') {
            // Buffer body, parse JSON once, hand the parsed object to the SDK
            // transport (which expects an already-parsed body when invoked via
            // its express-style three-arg signature).
            //
            // Enforce a max body size — 1 MB is far above any legitimate
            // MCP JSON-RPC frame (typical is < 20 KB). Previously any
            // process on 127.0.0.1 could POST a multi-GB body and OOM the
            // API because we buffered the whole payload before auth is
            // checked inside `mcp.handle`. Reject with 413 the moment the
            // running total exceeds the limit; destroy the request so the
            // socket doesn't stay open pumping more bytes.
            const MAX_BODY_BYTES = 1_048_576; // 1 MiB
            const chunks: Buffer[] = [];
            let total = 0;
            let aborted = false;
            req.on('data', (chunk: Buffer) => {
                if (aborted) return;
                total += chunk.length;
                if (total > MAX_BODY_BYTES) {
                    aborted = true;
                    res.statusCode = 413;
                    res.setHeader('content-type', 'application/json');
                    res.end(JSON.stringify({ error: 'request body too large' }));
                    req.destroy();
                    return;
                }
                chunks.push(chunk);
            });
            req.on('end', () => {
                if (aborted) return;
                const raw = Buffer.concat(chunks).toString('utf-8');
                let parsed: unknown = undefined;
                if (raw.length) {
                    try {
                        parsed = JSON.parse(raw);
                    } catch {
                        res.statusCode = 400;
                        res.setHeader('content-type', 'application/json');
                        res.end(JSON.stringify({ error: 'invalid JSON body' }));
                        return;
                    }
                }
                void mcp.handle(req, res, parsed).catch((err: unknown) => {
                    opts.onError(err, '[mcp] POST handler failed');
                    if (!res.headersSent) {
                        res.statusCode = 500;
                        res.end();
                    }
                });
            });
            req.on('error', (err: Error) => {
                opts.onError(err, '[mcp] request stream error');
                if (!res.headersSent) {
                    res.statusCode = 400;
                    res.end();
                }
            });
            return;
        }
        void mcp.handle(req, res).catch((err: unknown) => {
            opts.onError(err, '[mcp] handler failed');
            if (!res.headersSent) {
                res.statusCode = 500;
                res.end();
            }
        });
    });

    return new Promise<IMcpListener>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(opts.port, opts.host, () => {
            httpServer.removeListener('error', reject);
            resolve({ server: httpServer, mcp });
        });
    });
}
