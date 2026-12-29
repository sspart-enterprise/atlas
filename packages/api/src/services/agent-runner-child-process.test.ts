// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, readFileSync, statSync } from 'node:fs';
import type * as ChildProcess from 'node:child_process';

// The in-process CLI wrapper with `node:child_process` mocked: no binary runs,
// so these tests prove the argv/env/stdin handed to `spawn` and the SSE events
// the wrapper emits as the child streams, exits or fails to start. That the
// real CLI does the right thing with them is the masking integration test's
// job (`agent-runner-masking.integration.test.ts`, a real child process).
const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => ({
    ...(await importOriginal<typeof ChildProcess>()),
    spawn,
}));
vi.mock('../routes/events.js', () => ({ broadcastSSE: vi.fn() }));

import { broadcastSSE } from '../routes/events.js';
import { spawnAgentRun } from './agent-runner.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent as insertAnyAgent } from '../../tests/_items.js';

interface FakeChild extends EventEmitter {
    stdout: PassThrough;
    stderr: PassThrough;
    stdin: PassThrough;
    pid: number;
    stdinText: () => string;
}

function fakeChild(): FakeChild {
    const child = new EventEmitter() as FakeChild;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.pid = 4242;
    const written: Buffer[] = [];
    child.stdin.on('data', (b: Buffer) => written.push(b));
    child.stdinText = () => Buffer.concat(written).toString();
    return child;
}

/**
 * An agent whose memory is not regenerated after these runs. A finished run
 * regenerates the agent's memory in the background (cadence 1 by default),
 * and with AI on that spawns `claude` through this same mocked `spawn`: it
 * landed in the next test, after its `mockReset`, as a second call or the
 * first one, depending on timing. The cadence is set in the insert itself:
 * the previous test's background pass can read the next test's agent (same
 * id) between an insert and a later update, see cadence 1, and spawn.
 * Memory has its own tests (agent-memory*.test.ts).
 */
async function insertAgent(o: Parameters<typeof insertAnyAgent>[0] & { id: string }): Promise<void> {
    await insertAnyAgent({ ...o, memory_cadence: 100 });
}

const sse = vi.mocked(broadcastSSE);
const ai = process.env['ATLAS_AI_ENABLED'];
let child: FakeChild;

beforeEach(async () => {
    await truncateAll();
    sse.mockClear();
    spawn.mockReset();
    child = fakeChild();
    spawn.mockReturnValue(child);
    process.env['ATLAS_AI_ENABLED'] = 'true';
});

afterEach(() => {
    if (ai === undefined) delete process.env['ATLAS_AI_ENABLED'];
    else process.env['ATLAS_AI_ENABLED'] = ai;
});

afterAll(closeTestDb);

async function spawned(): Promise<{ bin: string; args: string[]; opts: { cwd: string; env: Record<string, string>; stdio: string[] } }> {
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    const [bin, args, opts] = spawn.mock.calls[0] as [string, string[], { cwd: string; env: Record<string, string>; stdio: string[] }];
    return { bin, args, opts };
}

function sseOfType(type: string): Array<Record<string, unknown>> {
    return sse.mock.calls.map((c) => c[0] as unknown as Record<string, unknown>).filter((e) => e['type'] === type);
}

async function runStatus(runId: string): Promise<string> {
    return (await testDb.selectFrom('agent_runs').select('status').where('id', '=', runId).executeTakeFirstOrThrow()).status as string;
}

describe('spawnCli (node:child_process mocked)', () => {
    it('spawns claude in print + stream-json mode with the slash command on stdin', async () => {
        await insertAgent({ id: 'agent-coder', cli: 'claude', model: 'claude-opus-4-7', status: 'active' });
        await spawnAgentRun({ agentId: 'agent-coder', issueType: null, issueId: null });

        const { bin, args, opts } = await spawned();
        expect(bin).toBe('claude');
        expect(args.slice(0, 2)).toEqual(['--print', '--verbose']);
        expect(args).toEqual(expect.arrayContaining(['--output-format', 'stream-json', '--disallowedTools', 'Task,WebFetch,WebSearch']));
        expect(args[args.indexOf('--model') + 1]).toBe('claude-opus-4-7');
        expect(args[args.indexOf('--effort') + 1]).toBe('medium');
        // The slash command must NOT be argv: the variadic --allowedTools would swallow it.
        expect(args.some((a) => a.startsWith('/atlas-'))).toBe(false);
        expect(opts.stdio).toEqual(['pipe', 'pipe', 'pipe']);
        expect(opts.env['ATLAS_RUN_TOKEN']).toMatch(/\S/);
        expect(child.stdinText()).toBe('/atlas-coder');
    });

    it('keeps the run token out of argv: the MCP config is a 0600 file, removed when the run ends', async () => {
        await insertAgent({ id: 'agent-coder', cli: 'claude', model: 'claude-opus-4-7', status: 'active' });
        const runId = await spawnAgentRun({ agentId: 'agent-coder', issueType: null, issueId: null });
        const { args, opts } = await spawned();
        const token = opts.env['ATLAS_RUN_TOKEN']!;
        expect(args.some((a) => a.includes(token))).toBe(false);
        const file = args[args.indexOf('--mcp-config') + 1]!;
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(readFileSync(file, 'utf8')).toContain(token);
        child.emit('exit', 0);
        await vi.waitFor(async () => expect(await runStatus(runId)).toBe('completed'));
        expect(existsSync(file)).toBe(false);
    });

    it('spawns copilot with -p trigger, per-run --agent and no stdin prompt', async () => {
        await insertAgent({ id: 'agent-coder', cli: 'copilot', model: 'gpt-5', status: 'active' });
        const runId = await spawnAgentRun({ agentId: 'agent-coder', issueType: null, issueId: null });

        const { bin, args, opts } = await spawned();
        expect(bin).toBe('copilot');
        expect(args[0]).toBe('-p');
        expect(args[1]).toMatch(/^Execute the atlas-coder agent/);
        expect(args[args.indexOf('--agent') + 1]).toBe(`atlas-${runId}`);
        expect(args).toEqual(expect.arrayContaining(['--allow-all-tools', '--autopilot', '--no-color']));
        expect(args[args.indexOf('--add-dir') + 1]).toBe(opts.cwd);
        expect(args).not.toContain('--print');
        expect(child.stdinText()).toBe('');
    });

    it('streams stdout lines (split across chunks) and stderr as agent_output, then run_completed on exit 0', async () => {
        await insertAgent({ id: 'agent-coder', status: 'active' });
        const runId = await spawnAgentRun({ agentId: 'agent-coder', issueType: null, issueId: null });
        await spawned();

        child.stdout.write('{"type":"assistant","n":');
        child.stdout.write('1}\n\n');
        child.stderr.write('mcp warning\n');
        child.stdout.write('tail-without-newline');
        await vi.waitFor(() => expect(sseOfType('agent_output')).toHaveLength(2));
        expect(sseOfType('agent_output').map((e) => e['output'])).toEqual([
            '{"type":"assistant","n":1}',
            '[stderr] mcp warning',
        ]);
        expect(sseOfType('agent_output')[0]).toMatchObject({ agentId: 'agent-coder', runId });

        child.emit('exit', 0);
        await vi.waitFor(() => expect(sseOfType('run_completed')).toHaveLength(1));
        expect(sseOfType('run_completed')[0]).toMatchObject({ runId, status: 'completed' });
        // The partial trailing line is flushed before finalize.
        expect(sseOfType('agent_output').map((e) => e['output'])).toContain('tail-without-newline');
        expect(await runStatus(runId)).toBe('completed');
    });

    it('emits run_error with the exit code when the CLI exits non-zero', async () => {
        await insertAgent({ id: 'agent-coder', status: 'active' });
        const runId = await spawnAgentRun({ agentId: 'agent-coder', issueType: null, issueId: null });
        await spawned();

        child.emit('exit', 3);
        await vi.waitFor(() => expect(sseOfType('run_error')).toHaveLength(1));
        expect(sseOfType('run_error')[0]).toMatchObject({ runId, status: 'error' });
        expect(String(sseOfType('run_error')[0]?.['errorDetail'])).toMatch(/^CLI exited with code 3/);
        expect(sseOfType('run_completed')).toHaveLength(0);
        expect(await runStatus(runId)).toBe('error');
    });

    it('classifies a spawn ENOENT as a missing CLI on run_error', async () => {
        await insertAgent({ id: 'agent-coder', status: 'active' });
        const runId = await spawnAgentRun({ agentId: 'agent-coder', issueType: null, issueId: null });
        await spawned();

        child.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
        await vi.waitFor(() => expect(sseOfType('run_error')).toHaveLength(1));
        expect(sseOfType('run_error')[0]).toMatchObject({ runId, errorDetail: 'spawn claude ENOENT' });
        expect(sseOfType('run_error')[0]?.['errorKind']).toBeTruthy();
    });

    it('records a synchronous spawn throw as a run error', async () => {
        spawn.mockImplementation(() => {
            throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        });
        await insertAgent({ id: 'agent-coder', status: 'active' });
        const runId = await spawnAgentRun({ agentId: 'agent-coder', issueType: null, issueId: null });

        await vi.waitFor(() => expect(sseOfType('run_error')).toHaveLength(1));
        expect(sseOfType('run_error')[0]).toMatchObject({ runId, errorDetail: 'Failed to spawn claude: EPERM' });
    });
});
