// A WebSocket upgrade the principal or authz hook refuses (401/403) is answered
// on the raw upgrade socket. @fastify/websocket only destroys that socket when
// its own onRequest hook flagged the request, and ours run first, so the
// socket used to stay open on the server forever (CLOSE_WAIT once the client
// left): a leak per refused upgrade — a revoked runner retried every 30 s —
// and `app.close()` never returned. Found by tests/runner-e2e.
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';
import { closeTestDb } from '../tests/_pg-db.js';

let app: FastifyInstance;
let port = 0;

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

/** Send a raw upgrade request; resolve with what came back once the server closes the socket (or 'open' after 3 s). */
function upgrade(path: string, headers: string): Promise<string> {
    return new Promise((resolve) => {
        const sock = connect(port, '127.0.0.1');
        let got = '';
        const timer = setTimeout(() => {
            sock.destroy();
            resolve(`still open: ${got}`);
        }, 3_000);
        sock.on('data', (c) => (got += c.toString()));
        sock.on('close', () => {
            clearTimeout(timer);
            resolve(got);
        });
        sock.write(
            `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${headers}\r\n`,
        );
    });
}

describe('refused WebSocket upgrades', () => {
    it('answers 401 and closes the socket: a revoked runner token, a terminal stream without a session', async () => {
        const runner = await upgrade('/api/runners/connect', 'Authorization: Bearer atrn_revoked-or-unknown\r\n');
        expect(runner).toMatch(/^HTTP\/1\.1 401/);
        const terminal = await upgrade('/api/cli/sessions/x/stream', '');
        expect(terminal).toMatch(/^HTTP\/1\.1 401/);
    });
});
