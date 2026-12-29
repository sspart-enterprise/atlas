// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { gunzipSync } from 'node:zlib';
import type { App } from '../http/app.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp } from '../../tests/_auth.js';
import { closeTestDb } from '../../tests/_pg-db.js';
import { ATLAS_VERSION } from '../config.js';

let app: App;

beforeAll(async () => {
    app = await buildTestApp({ as: 'anonymous' });
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

/** name → content of every regular file in a ustar archive (pax/GNU long-name records skipped). */
function untar(tar: Buffer): Map<string, Buffer> {
    const files = new Map<string, Buffer>();
    for (let at = 0; at + 512 <= tar.length; ) {
        const header = tar.subarray(at, at + 512);
        if (header.every((b) => b === 0)) break;
        const field = (from: number, len: number) => header.toString('utf8', from, from + len).replace(/\0.*$/s, '');
        const size = parseInt(field(124, 12).trim() || '0', 8);
        const prefix = field(345, 155);
        const name = (prefix ? `${prefix}/` : '') + field(0, 100);
        const type = field(156, 1);
        if (type === '0' || type === '') files.set(name.replace(/^\.\//, ''), tar.subarray(at + 512, at + 512 + size));
        at += 512 + Math.ceil(size / 512) * 512;
    }
    return files;
}

describe('GET /runner/atlas-runner.tgz', () => {
    it('serves an installable runner package without a session', async () => {
        const res = await app.inject({ method: 'GET', url: '/runner/atlas-runner.tgz' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toBe('application/gzip');
        expect(res.headers['content-disposition']).toBe(`attachment; filename="atlas-runner-${ATLAS_VERSION}.tgz"`);

        const files = untar(gunzipSync(res.rawPayload));
        const pkg = JSON.parse(files.get('package/package.json')?.toString('utf8') ?? '{}') as {
            name: string;
            version: string;
            bin: Record<string, string>;
            dependencies: Record<string, string>;
            bundleDependencies: string[];
        };
        expect(pkg.name).toBe('atlas-runner');
        // The package matches the server's own version.
        expect(pkg.version).toBe(ATLAS_VERSION);
        expect(pkg.bin['atlas-runner']).toBe('./bin/atlas-runner.mjs');
        expect(pkg.bundleDependencies).toEqual(['@atlas/shared', '@atlas/mcp']);
        // npm cannot resolve a workspace protocol outside this repo.
        expect(JSON.stringify(pkg)).not.toContain('workspace:');
        for (const dep of ['node-pty', 'tsx', 'zod', '@modelcontextprotocol/sdk']) expect(pkg.dependencies[dep]).toBeTruthy();

        expect(files.has('package/bin/atlas-runner.mjs')).toBe(true);
        expect(files.has('package/src/cli.ts')).toBe(true);
        expect(files.has('package/node_modules/@atlas/shared/src/index.ts')).toBe(true);
        expect(files.has('package/node_modules/@atlas/mcp/src/http-handler.ts')).toBe(true);
        expect([...files.keys()].filter((f) => f.endsWith('.test.ts'))).toEqual([]);
    }, 60_000);

    it('keeps any other /runner path behind a session (fail closed)', async () => {
        const res = await app.inject({ method: 'GET', url: '/runner/secret.txt' });
        expect(res.statusCode).toBe(401);
    });
});
