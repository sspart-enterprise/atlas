// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHttpMcpHandler } from '@atlas/mcp/http-handler';

const MAX_BODY_BYTES = 1_048_576;

export interface IMcpProxy {
    url: string;
    /** A job's run token is accepted only while the job runs (it expires with the job). */
    allow: (token: string) => void;
    revoke: (token: string) => void;
    close: () => Promise<void>;
}

function bearer(req: IncomingMessage): string {
    const auth = req.headers['authorization'];
    return typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

function readBody(req: IncomingMessage): Promise<Buffer | null> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        req.on('data', (c: Buffer) => {
            total += c.length;
            if (total > MAX_BODY_BYTES) {
                req.destroy();
                resolve(null);
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

function send(res: ServerResponse, status: number, body: unknown): void {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
}

/**
 * The runner's local MCP + API proxy on 127.0.0.1. An agent's
 * `atlas` MCP server and its `.atlas/scripts` (`ATLAS_API_URL`) point here; the
 * proxy forwards to the Org server with the job's run token, which pins the
 * agent's identity and scopes it to the run's project. Anything else on the
 * machine without a live run token gets a 401.
 */
export async function startMcpProxy(serverUrl: string, port: number): Promise<IMcpProxy> {
    const base = serverUrl.replace(/\/+$/, '');
    const live = new Set<string>();
    const mcp = await createHttpMcpHandler({ apiBase: base, requestTimeoutMs: 30_000, bearerToken: '', boundAgentId: '' });

    const server: Server = createServer((req, res) => {
        void (async () => {
            const token = bearer(req);
            if (!token || !live.has(token)) return send(res, 401, { error: 'No live Atlas job holds this token', kind: 'unauthorized' });
            const path = (req.url ?? '/').split('?')[0] ?? '/';
            const body = req.method === 'GET' || req.method === 'HEAD' ? Buffer.alloc(0) : await readBody(req);
            if (body === null) return send(res, 413, { error: 'request body too large' });
            if (path === '/mcp') {
                let parsed: unknown;
                if (body.length) {
                    try {
                        parsed = JSON.parse(body.toString('utf8'));
                    } catch {
                        return send(res, 400, { error: 'invalid JSON body' });
                    }
                }
                await mcp.handle(req, res, parsed);
                return;
            }
            if (!path.startsWith('/api/')) return send(res, 404, { error: 'not found' });
            const headers: Record<string, string> = {};
            for (const [k, v] of Object.entries(req.headers)) {
                if (typeof v === 'string' && !['host', 'connection', 'content-length', 'origin'].includes(k)) headers[k] = v;
            }
            const upstream = await fetch(`${base}${req.url ?? path}`, {
                method: req.method ?? 'GET',
                headers,
                ...(body.length ? { body: new Uint8Array(body) } : {}),
                // The agent's token rides in the forwarded headers: a redirect
                // would carry it (and the body) to wherever Location points.
                redirect: 'error',
            });
            res.statusCode = upstream.status;
            upstream.headers.forEach((value, key) => {
                if (key !== 'content-encoding' && key !== 'transfer-encoding' && key !== 'content-length') res.setHeader(key, value);
            });
            res.end(Buffer.from(await upstream.arrayBuffer()));
        })().catch((err: unknown) => {
            if (!res.headersSent) send(res, 502, { error: `Atlas server unreachable: ${(err as Error).message}` });
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve());
    });
    const { port: bound } = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${bound}`,
        allow: (t) => live.add(t),
        revoke: (t) => live.delete(t),
        close: async () => {
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await mcp.close();
        },
    };
}
