// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, afterEach, afterAll } from 'vitest';
import type { App } from '../http/app.js';
import { buildTestApp, ensureTestSession, runAs, TEST_USER_ID } from '../../tests/_auth.js';
import { __resetCliAvailabilityCacheForTest } from '../services/cli-availability.js';
import { closeTestDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent } from '../../tests/_items.js';
import { SIMULATED_CAPS, connectFake, makeRunner } from '../../tests/_fake-runner.js';
import { resetRunnerGateway } from '../services/runner-rpc.js';

// The real spawn path, pointed at binaries we control: the running node
// binary answers `--version` like a real CLI would, and a missing path
// stands in for an uninstalled one.
let app: App;
const saved = {
    claude: process.env['ATLAS_CLAUDE_BINARY'],
    copilot: process.env['ATLAS_COPILOT_BINARY'],
    codex: process.env['ATLAS_CODEX_BINARY'],
    gemini: process.env['ATLAS_GEMINI_BINARY'],
    opencode: process.env['ATLAS_OPENCODE_BINARY'],
};

beforeEach(async () => {
    __resetCliAvailabilityCacheForTest();
    process.env['ATLAS_CLAUDE_BINARY'] = process.execPath;
    process.env['ATLAS_COPILOT_BINARY'] = '/nonexistent/atlas-test/copilot';
    process.env['ATLAS_CODEX_BINARY'] = '/nonexistent/atlas-test/codex';
    process.env['ATLAS_GEMINI_BINARY'] = '/nonexistent/atlas-test/gemini';
    process.env['ATLAS_OPENCODE_BINARY'] = '/nonexistent/atlas-test/opencode';
    if (!app) {
        app = await buildTestApp({ logger: false });
        await app.ready();
    }
});

afterEach(() => {
    for (const [cli, value] of Object.entries(saved)) {
        const key = `ATLAS_${cli.toUpperCase()}_BINARY`;
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

describe('GET /api/cli/availability', () => {
    it('returns one entry per CLI with ollama probing the claude binary', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/cli/availability' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual([
            { cli: 'claude', binary: process.execPath, available: true, version: process.version },
            {
                cli: 'copilot',
                binary: '/nonexistent/atlas-test/copilot',
                available: false,
                version: null,
            },
            { cli: 'ollama', binary: process.execPath, available: true, version: process.version },
            { cli: 'codex', binary: '/nonexistent/atlas-test/codex', available: false, version: null },
            // W10 64404f24: gemini is the fifth CLI.
            { cli: 'gemini', binary: '/nonexistent/atlas-test/gemini', available: false, version: null },
            // ADR 0048: opencode is the sixth.
            { cli: 'opencode', binary: '/nonexistent/atlas-test/opencode', available: false, version: null },
        ]);
    });

    it('caches the probe so a changed binary is not re-spawned within the window', async () => {
        await app.inject({ method: 'GET', url: '/api/cli/availability' });
        process.env['ATLAS_CLAUDE_BINARY'] = '/nonexistent/atlas-test/claude';
        const res = await app.inject({ method: 'GET', url: '/api/cli/availability' });
        expect(res.json()[0]).toMatchObject({ cli: 'claude', available: true });

        __resetCliAvailabilityCacheForTest();
        const fresh = await app.inject({ method: 'GET', url: '/api/cli/availability' });
        expect(fresh.json()[0]).toEqual({
            cli: 'claude',
            binary: '/nonexistent/atlas-test/claude',
            available: false,
            version: null,
        });
    });
});

describe('GET /api/cli/availability in runner mode', () => {
    const savedMode = process.env['ATLAS_EXECUTION'];
    afterEach(() => {
        process.env['ATLAS_EXECUTION'] = savedMode;
        resetRunnerGateway();
    });

    it("answers from the signed-in user's own online runners; a run nobody started has none", async () => {
        process.env['ATLAS_EXECUTION'] = 'runner';
        await truncateAll();
        resetRunnerGateway();
        await ensureTestSession('admin');
        await connectFake(await makeRunner('laptop', TEST_USER_ID.admin), {
            capabilities: { ...SIMULATED_CAPS, simulated: false, claude: true, versions: { claude: '2.0.1' } },
        });

        const mine = await app.inject({ method: 'GET', url: '/api/cli/availability' });
        expect(mine.statusCode).toBe(200);
        expect(mine.json().find((c: { cli: string }) => c.cli === 'claude')).toMatchObject({ available: true, version: '2.0.1' });

        await insertAgent({ id: 'cav-agent' });
        const run = await app.inject({ method: 'GET', url: '/api/cli/availability', headers: { cookie: '', ...(await runAs('cav-agent')) } });
        expect(run.statusCode).toBe(200);
        expect(run.json().every((c: { available: boolean }) => !c.available)).toBe(true);
    });
});
