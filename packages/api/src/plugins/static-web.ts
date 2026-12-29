// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { App, Reply, Req } from '../http/app.js';
import { decodedPath } from '../services/principal.js';

// The server image serves the built web bundle and the API on one
// origin, so there is no CORS and the session cookie is first-party.
const DEFAULT_DIST = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'web', 'dist');

/** CSP sources for index.html's inline scripts (the theme boot script), so script-src needs no 'unsafe-inline'. */
export function inlineScriptHashes(distDir: string = DEFAULT_DIST): string[] {
    const index = join(distDir, 'index.html');
    if (!existsSync(index)) return [];
    return [...readFileSync(index, 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
        ([, body]) => `'sha256-${createHash('sha256').update(body ?? '').digest('base64')}'`,
    );
}

/** Serve `distDir` with an SPA fallback. False (and nothing registered) when it has no index.html. */
export async function registerStaticWeb(app: App, distDir: string = DEFAULT_DIST): Promise<boolean> {
    if (!existsSync(join(distDir, 'index.html'))) return false;
    const files = express.static(distDir, { redirect: false }) as unknown as (req: Req, res: Reply, next: (err?: unknown) => void) => void;
    app.onNotFound(
        (req, reply) =>
            new Promise((resolve, reject) => {
                // Client-side routes get the app shell; /api paths never get HTML.
                const isApi = decodedPath(req.url).startsWith('/api/');
                if (req.method !== 'GET' || isApi) return resolve(reply.status(404).send({ error: 'Not found', kind: 'not_found' }));
                reply.once('close', () => resolve(undefined));
                files(req, reply, (err) => (err ? reject(err as Error) : reply.sendFile('index.html', { root: distDir })));
            }),
    );
    return true;
}
