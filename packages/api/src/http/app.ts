// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createServer, ServerResponse, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pipeline, Readable, type Duplex } from 'node:stream';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import inject, { type InjectOptions, type Response as InjectResponse } from 'light-my-request';
import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import { WebSocket, WebSocketServer } from 'ws';
import { compressed } from './compression.js';

// Every route is registered here and nowhere else, so each one runs the same
// chain in the same order: request hooks (principal), the route's own check, body parser, pre-handlers
// (access rule, item lock), handler. A path no route matches runs the request
// hooks too, then the not-found handler.

export type { InjectOptions, InjectResponse, Logger };

export interface Req extends Request<Record<string, string>, unknown, unknown, Record<string, unknown>> {
    log: Logger;
    /** The client address (`trust proxy` applied). */
    ip: string;
    /** The multipart file part, or null when the body has none. Read by the handler, after the access checks. */
    file: (maxBytes?: number) => Promise<IUpload | null>;
}
export type Reply = Response;
export type Handler = (req: Req, reply: Reply) => unknown;
type ErrorHandler = (err: unknown, req: Req, reply: Reply) => unknown;

interface IUpload {
    filename: string;
    mimetype: string;
    fields: Record<string, string>;
    /** Rejects with a 413 when the file is over the limit. */
    toBuffer: () => Promise<Buffer>;
}

interface IRouteOptions {
    /** The route's own check, between the principal and the access rule; a reply sent here ends the request. */
    preCheck?: Handler;
    bodyLimit?: number;
    /** Accept a form body. Off everywhere else: no other route takes one. */
    form?: boolean;
    /** Another content type to read as JSON. */
    jsonType?: string;
}

export interface IAppOptions {
    /** `false` in tests: nothing is logged. */
    logger?: (LoggerOptions & { stream?: DestinationStream }) | false;
    logRequests?: boolean;
    trustProxy?: boolean | string[];
    middleware?: RequestHandler[];
    onError?: ErrorHandler;
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type RegisterRoute = (url: string, ...rest: [Handler] | [IRouteOptions, Handler]) => void;
type SocketHandler = (socket: WebSocket, req: Req) => void;

interface IRoute {
    method: Method;
    url: string;
    options: IRouteOptions;
    handler: Handler;
}
interface IUpgrade {
    socket: Duplex;
    head: Buffer;
}

export interface App extends Record<Method, RegisterRoute> {
    log: Logger;
    server: Server;
    routes: ReadonlyArray<{ method: string; url: string }>;
    /** A GET route that upgrades to a WebSocket once every check has passed. */
    websocket: (url: string, options: IRouteOptions, handler: SocketHandler) => void;
    onRequest: (hook: Handler) => void;
    /** Runs after the body is parsed, on every route or only on those under `prefix`. */
    preHandler: (hook: Handler, prefix?: string) => void;
    onNotFound: (handler: Handler) => void;
    register: (routes: (app: App) => unknown) => Promise<void>;
    ready: () => Promise<void>;
    listen: (o: { port: number; host: string }) => Promise<void>;
    close: () => Promise<void>;
    inject: (o: InjectOptions | string) => Promise<InjectResponse>;
    injectWS: (url: string, o?: { headers?: Record<string, string> }) => Promise<WebSocket>;
}

const BODY_LIMIT = 1024 * 1024;
const UPLOAD_LIMIT = 5 * 1024 * 1024;
const MULTIPART_OVERHEAD = 64 * 1024;
const upgrades = new WeakMap<IncomingMessage, IUpgrade>();
const answered = new WeakSet<Reply>();

const httpError = (statusCode: number, message: string): Error => Object.assign(new Error(message), { statusCode });

// Express tries routes in registration order; `/tasks/export` must win over
// `/tasks/:id` wherever each is declared.
function rank(segment: string): number {
    if (segment.includes('*')) return 3;
    if (!segment.includes(':')) return 0;
    return /^:\w+$/.test(segment) ? 2 : 1;
}
export function byPrecedence(a: { url: string }, b: { url: string }): number {
    const [x, y] = [a.url.split('/'), b.url.split('/')];
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
        const d = rank(x[i]!) - rank(y[i]!);
        if (d) return d;
    }
    return x.length - y.length;
}

/** `__proto__` in a body would reach every object spread or merged from it. */
function noPrototype(this: unknown, key: string, value: unknown): unknown {
    if (key === '__proto__' || (key === 'constructor' && value !== null && typeof value === 'object' && 'prototype' in value)) {
        throw new SyntaxError('Object contains forbidden prototype property');
    }
    return value;
}

function bodyParser(o: IRouteOptions): RequestHandler[] {
    const limit = o.bodyLimit ?? BODY_LIMIT;
    return [
        express.json({ limit, strict: false, reviver: noPrototype, type: ['application/json', ...(o.jsonType ? [o.jsonType] : [])] }),
        express.text({ limit }),
        express.raw({ limit, type: 'application/zip' }),
        ...(o.form ? [express.urlencoded({ limit, extended: false })] : []),
        (req, _res, next) => {
            const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;
            if (hasBody && req.body === undefined && !req.is('multipart/form-data')) throw httpError(415, 'Unsupported Media Type');
            next();
        },
    ];
}
const defaultParser = bodyParser({});

function readUpload(req: Request, res: Response, maxBytes: number): Promise<IUpload | null> {
    const tooLarge = httpError(413, 'request file too large');
    const refused: IUpload = { filename: '', mimetype: '', fields: {}, toBuffer: () => Promise.reject(tooLarge) };
    return new Promise((resolve, reject) => {
        const read = express.raw({ type: 'multipart/form-data', limit: maxBytes + MULTIPART_OVERHEAD });
        void read(req, res, (err?: unknown) => {
            if (err) return (err as { statusCode?: number }).statusCode === 413 ? resolve(refused) : reject(err as Error);
            // Node's own parser: the body is already in memory, bounded above.
            new globalThis.Response(req.body as BodyInit, { headers: { 'content-type': String(req.headers['content-type']) } }).formData().then(
                (form) => {
                    const entries = [...form.entries()];
                    const file = entries.map(([, v]) => v).find((v) => typeof v !== 'string');
                    if (!file) return resolve(null);
                    resolve({
                        filename: file.name.split(/[\\/]/).pop() ?? '',
                        mimetype: file.type,
                        fields: Object.fromEntries(entries.filter((e): e is [string, string] => typeof e[1] === 'string')),
                        toBuffer: async () => {
                            if (file.size > maxBytes) throw tooLarge;
                            return Buffer.from(await file.arrayBuffer());
                        },
                    });
                },
                () => reject(httpError(400, 'Malformed multipart body')),
            );
        });
    });
}

/** `send`: a string is text unless typed (never HTML), a stream is piped, anything else is JSON; large text is compressed. */
function installSend(req: Request, res: Response): void {
    const send = res.send.bind(res);
    res.send = (body?: unknown) => {
        answered.add(res);
        if (body === undefined) {
            res.end();
            return res;
        }
        if (body instanceof Readable) {
            if (!res.getHeader('content-type')) res.type('application/octet-stream');
            pipeline(body, res, (err) => {
                if (err) (req as Req).log.error({ err }, 'response stream failed');
            });
            return res;
        }
        const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
        if (!res.getHeader('content-type')) {
            res.type(Buffer.isBuffer(body) ? 'application/octet-stream' : typeof body === 'string' ? 'text/plain' : 'application/json');
        }
        const smaller = compressed(req, res, payload);
        if (!smaller) return send(payload);
        void smaller.then(send);
        return res;
    };
}

/**
 * Express swaps a request's prototype for its own. Handed the Express app
 * itself, light-my-request works around that by patching Express's prototypes
 * for the whole process, which breaks every real connection after it.
 */
function keepOwnMethods(o: object): void {
    const { constructor: _, ...methods } = Object.getOwnPropertyDescriptors(Object.getPrototypeOf(o) as object);
    Object.defineProperties(o, methods);
}

const hook =
    (fn: Handler): RequestHandler =>
    async (req, res, next) => {
        await fn(req as unknown as Req, res);
        if (!answered.has(res)) next();
    };

const terminal =
    (fn: Handler): RequestHandler =>
    async (req, res) => {
        const result = await fn(req as unknown as Req, res);
        if (result !== undefined && result !== res && !answered.has(res) && !res.headersSent) res.send(result);
    };

export function createApp(o: IAppOptions = {}): App {
    const { stream, ...logging } = o.logger === false ? { level: 'silent', stream: undefined } : (o.logger ?? {});
    const log = stream ? pino(logging, stream) : pino(logging);
    const web = express();
    web.disable('x-powered-by');
    web.disable('etag');
    web.set('trust proxy', o.trustProxy ?? false);

    const routes: IRoute[] = [];
    const requestHooks: Handler[] = [];
    const preHandlers: Array<{ hook: Handler; prefix: string }> = [];
    const sockets = new WebSocketServer({ noServer: true });
    let notFound: Handler = (_req, reply) => reply.status(404).send({ error: 'Not found', kind: 'not_found' });
    let count = 0;
    let router: express.Router | null = null;

    web.use((req, res, next) => {
        const r = req as unknown as Req;
        r.log = log.child({ reqId: `req-${(++count).toString(36)}` });
        r.file = (maxBytes = UPLOAD_LIMIT) => readUpload(req, res, maxBytes);
        installSend(req, res);
        if (o.logRequests) {
            const start = performance.now();
            r.log.info({ req: { method: req.method, url: req.url, remoteAddress: req.ip } }, 'incoming request');
            res.once('finish', () => r.log.info({ res: { statusCode: res.statusCode }, responseTime: performance.now() - start }, 'request completed'));
        }
        next();
    });
    for (const m of o.middleware ?? []) web.use(m);
    web.use((req, res, next) => {
        router ??= buildRouter();
        router(req, res, next);
    });
    web.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
        if (res.headersSent || !o.onError) return next(err);
        return o.onError(err, req as unknown as Req, res);
    });

    function buildRouter(): express.Router {
        const r = express.Router({ caseSensitive: true, strict: true });
        const before = requestHooks.map(hook);
        for (const route of [...routes].sort(byPrecedence)) {
            const { bodyLimit, form, jsonType, preCheck } = route.options;
            const checks = preHandlers.filter((p) => `${route.url}/`.startsWith(p.prefix)).map((p) => hook(p.hook));
            const parser = route.method === 'get' ? [] : bodyLimit || form || jsonType ? bodyParser(route.options) : defaultParser;
            r[route.method](route.url, ...before, ...(preCheck ? [hook(preCheck)] : []), ...parser, ...checks, terminal(route.handler));
        }
        r.use(...before, terminal((req, reply) => notFound(req, reply)));
        return r;
    }

    function add(method: Method, url: string, options: IRouteOptions, handler: Handler): void {
        if (routes.some((r) => r.method === method && r.url === url)) throw new Error(`Route ${method.toUpperCase()} ${url} is declared twice`);
        routes.push({ method, url, options, handler });
        router = null;
    }
    const register =
        (method: Method): RegisterRoute =>
        (url, ...rest) =>
            rest.length === 1 ? add(method, url, {}, rest[0]) : add(method, url, rest[0], rest[1]);

    const server = createServer(web);
    // Longer than a load balancer's idle timeout (60 s), so it never reuses a connection this side just closed.
    server.keepAliveTimeout = 72_000;
    server.headersTimeout = 75_000;
    // An upgrade runs the same chain as any request. A refusal is a plain HTTP
    // answer on the raw socket, which nothing else would close.
    server.on('upgrade', (req, socket, head) => {
        const res = new ServerResponse(req);
        res.shouldKeepAlive = false;
        res.assignSocket(socket as never);
        upgrades.set(req, { socket, head });
        socket.on('error', () => socket.destroy());
        res.once('finish', () => socket.end(() => socket.destroy()));
        web(req, res);
    });

    const listen: App['listen'] = ({ port, host }) =>
        new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, host, () => {
                server.off('error', reject);
                resolve();
            });
        });

    return {
        log,
        server,
        get routes() {
            return routes.map((r) => ({ method: r.method.toUpperCase(), url: r.url }));
        },
        get: register('get'),
        post: register('post'),
        put: register('put'),
        patch: register('patch'),
        delete: register('delete'),
        websocket(url, options, handler) {
            add('get', url, options, (req, reply) => {
                const up = upgrades.get(req);
                if (!up) return reply.status(404).send({ error: 'Not found', kind: 'not_found' });
                reply.detachSocket(up.socket as never);
                sockets.handleUpgrade(req, up.socket, up.head, (socket) => handler(socket, req));
                return undefined;
            });
        },
        onRequest: (h) => void requestHooks.push(h),
        preHandler: (h, prefix = '') => void preHandlers.push({ hook: h, prefix: prefix && `${prefix}/` }),
        onNotFound: (h) => void (notFound = h),
        async register(fn) {
            await fn(this);
        },
        ready: async () => void (router ??= buildRouter()),
        listen,
        async close() {
            for (const s of sockets.clients) s.close();
            if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
        },
        inject: (opts) =>
            inject((req, res) => {
                keepOwnMethods(req);
                keepOwnMethods(res);
                web(req, res);
            }, opts),
        async injectWS(url, opts = {}) {
            if (!server.listening) await listen({ port: 0, host: '127.0.0.1' });
            const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}${url}`, { headers: opts.headers });
            await new Promise<void>((resolve, reject) => {
                socket.once('open', resolve);
                socket.once('error', reject);
            });
            return socket;
        },
    };
}
