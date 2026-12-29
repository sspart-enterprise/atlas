// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// `local.rpc` / folder picker, against a fake runner socket.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ILocalRpcPayload } from '@atlas/shared';
import { createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import { SIMULATED_CAPS, connectFake, makeRunner, makeSharedRunner, type FakeSocket } from '../../tests/_fake-runner.js';
import { resetRunnerGateway } from './runner-rpc.js';
import type { RunnerRow } from './runners.js';
import { revealOnRunner, runnerCliAvailability, runnerFs } from './runner-local.js';

let userId: string;
let runner: RunnerRow;
let sock: FakeSocket;
let asked: ILocalRpcPayload[];

beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    userId = (await createTestUser()).user.id;
    runner = await makeRunner('laptop', userId);
    asked = [];
    sock = await connectFake(runner, {
        capabilities: { ...SIMULATED_CAPS, simulated: false, claude: true, ollama: true, versions: { claude: '2.0.1' } },
    });
    sock.reply = (start) => {
        const p = start.payload as ILocalRpcPayload;
        asked.push(p);
        return { ok: true, op: p.op };
    };
});
afterEach(() => resetRunnerGateway());
afterAll(async () => {
    await closeTestDb();
});

describe('runnerFs', () => {
    it('sends each op to the runner', async () => {
        await runnerFs(runner.id, { op: 'list' });
        await runnerFs(runner.id, { op: 'list', path: '/a' });
        await runnerFs(runner.id, { op: 'stat', path: '/a' });
        await runnerFs(runner.id, { op: 'join', base: '/a', name: 'b' });
        await expect(runnerFs(runner.id, { op: 'home' })).resolves.toEqual({ ok: true, op: 'fs.home' });
        expect(asked).toEqual([
            { op: 'fs.list', path: '' },
            { op: 'fs.list', path: '/a' },
            { op: 'fs.stat', path: '/a' },
            { op: 'fs.join', base: '/a', name: 'b' },
            { op: 'fs.home' },
        ]);
    });

    it('validates the query before asking', async () => {
        await expect(runnerFs(runner.id, { op: 'stat', path: '  ' })).rejects.toMatchObject({ status: 400 });
        await expect(runnerFs(runner.id, { op: 'stat' })).rejects.toMatchObject({ status: 400 });
        await expect(runnerFs(runner.id, { op: 'join', base: '/a' })).rejects.toMatchObject({ status: 400 });
        await expect(runnerFs(runner.id, { op: 'join', name: 'b' })).rejects.toMatchObject({ status: 400 });
        await expect(runnerFs(runner.id, { op: 'nope' })).rejects.toMatchObject({ status: 400 });
        expect(asked).toEqual([]);
    });

    it('answers 409 runner_offline for a runner that is not connected', async () => {
        sock.close();
        await expect(runnerFs(runner.id, { op: 'home' })).rejects.toMatchObject({ status: 409, message: expect.stringContaining('laptop') });
        await expect(runnerFs('ghost', { op: 'home' })).rejects.toMatchObject({ status: 409, message: expect.stringContaining('ghost') });
    });

    it.each([
        ['Path not found: /x', 404],
        ['/x is not a directory', 400],
        ['repo r is not cloned on this runner', 409],
        ['something else', 409],
    ])('maps the runner error "%s" to %i', async (error, status) => {
        sock.reply = () => {
            throw new Error(error);
        };
        await expect(runnerFs(runner.id, { op: 'home' })).rejects.toMatchObject({ status: status, message: error });
    });
});

describe('revealOnRunner', () => {
    it('prefers an online runner that already has the clone', async () => {
        await insertProject('p1');
        const other = await makeRunner('desk', userId);
        const otherSock = await connectFake(other);
        const otherAsked: unknown[] = [];
        otherSock.reply = (s) => {
            otherAsked.push(s.payload);
            return { ok: true };
        };
        await testDb.insertInto('runner_checkouts').values({ runner_id: other.id, repo_id: 'p1', path: '/c', clone_status: 'ready' }).execute();
        await revealOnRunner(userId, 'p1');
        expect(otherAsked).toEqual([{ op: 'reveal', repo_id: 'p1' }]);
        expect(asked).toEqual([]);
    });

    it("falls back to the user's runner when no online runner has it", async () => {
        await revealOnRunner(userId, 'p1');
        expect(asked).toEqual([{ op: 'reveal', repo_id: 'p1' }]);
    });
});

describe('runnerCliAvailability', () => {
    it("reports what the caller's online runners found", async () => {
        const out = await runnerCliAvailability(userId);
        expect(out).toEqual([
            { cli: 'claude', binary: 'claude', available: true, version: '2.0.1' },
            { cli: 'copilot', binary: 'copilot', available: false, version: null },
            { cli: 'ollama', binary: 'claude', available: true, version: '2.0.1' },
            { cli: 'codex', binary: 'codex', available: false, version: null },
            // W10 64404f24: gemini is the fifth CLI.
            { cli: 'gemini', binary: 'gemini', available: false, version: null },
            { cli: 'opencode', binary: 'opencode', available: false, version: null },
        ]);
    });

    it('lists gemini with its version from a runner hello', async () => {
        sock.close();
        await connectFake(runner, { capabilities: { ...SIMULATED_CAPS, simulated: false, gemini: true, versions: { gemini: '0.68.0' } } });
        expect((await runnerCliAvailability(userId)).find((c) => c.cli === 'gemini')).toEqual({ cli: 'gemini', binary: 'gemini', available: true, version: '0.68.0' });
    });

    it('lists opencode with its version from a runner hello (ADR 0048)', async () => {
        sock.close();
        await connectFake(runner, { capabilities: { ...SIMULATED_CAPS, simulated: false, opencode: true, versions: { opencode: '1.19.5' } } });
        expect((await runnerCliAvailability(userId)).find((c) => c.cli === 'opencode')).toEqual({ cli: 'opencode', binary: 'opencode', available: true, version: '1.19.5' });
    });

    it('reports nothing available with no user, or when the runner is offline', async () => {
        expect((await runnerCliAvailability(null)).every((c) => !c.available)).toBe(true);
        sock.close();
        expect((await runnerCliAvailability(userId)).every((c) => !c.available)).toBe(true);
    });

    it('counts an online shared runner for a caller whose own runners lack the CLI', async () => {
        sock.close();
        await connectFake(await makeSharedRunner(), { capabilities: { ...SIMULATED_CAPS, simulated: false, claude: true, versions: { claude: '2.1.0' } } });
        const claude = (await runnerCliAvailability(userId)).find((c) => c.cli === 'claude');
        expect(claude).toEqual({ cli: 'claude', binary: 'claude', available: true, version: '2.1.0' });
    });

    it('lists codex in CLI availability from the runner hello', async () => {
        sock.close();
        await connectFake(runner, { capabilities: { ...SIMULATED_CAPS, simulated: false, codex: true, versions: { codex: '1.2.3' } } });
        const list = await runnerCliAvailability(userId);
        expect(list.find((c) => c.cli === 'codex')).toEqual({ cli: 'codex', binary: 'codex', available: true, version: '1.2.3' });
    });

    it('a found CLI with no version reports null', async () => {
        sock.close();
        await connectFake(runner, { capabilities: { ...SIMULATED_CAPS, copilot: true, versions: {} } });
        const copilot = (await runnerCliAvailability(userId)).find((c) => c.cli === 'copilot');
        expect(copilot).toEqual({ cli: 'copilot', binary: 'copilot', available: true, version: null });
    });
});
