// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

vi.mock('../routes/events.js', () => ({ broadcastSSE: vi.fn() }));

import { spawnAgentRun } from './agent-runner.js';
import { environmentSecretsService } from './environment-secrets.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent } from '../../tests/_items.js';

// The in-process run path (no runner): a real child process prints an org
// secret, and the stored transcript has it masked, as a runner masks its runs.
// `claude` on PATH is a stand-in — on Windows an npm-style `.cmd` shim, which
// `resolveSpawn` walks to its `.js`; elsewhere a shell script.

const env = { ai: process.env['ATLAS_AI_ENABLED'], path: process.env['PATH'] };
let bin: string;

beforeEach(async () => {
    await truncateAll();
    await insertAgent({ id: 'agent-coder', status: 'active' });
    bin = mkdtempSync(join(tmpdir(), 'atlas-mask-cli-'));
    writeFileSync(
        join(bin, 'claude.js'),
        `const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
say({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'token ghp_orgsecret123 here' }] } });
say({ type: 'result', result: 'done', total_cost_usd: 0.01 });`,
    );
    writeFileSync(join(bin, 'claude.cmd'), '@ECHO off\r\nnode "%dp0%\\claude.js" %*\r\n');
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec node "${join(bin, 'claude.js')}" "$@"\n`);
    chmodSync(join(bin, 'claude'), 0o755);
    process.env['ATLAS_AI_ENABLED'] = 'true';
    process.env['PATH'] = `${bin}${delimiter}${env.path ?? ''}`;
    await environmentSecretsService.replaceAll([{ key: 'ORG_TOKEN', value: 'ghp_orgsecret123' }]);
});

afterEach(() => {
    process.env['PATH'] = env.path;
    if (env.ai === undefined) delete process.env['ATLAS_AI_ENABLED'];
    else process.env['ATLAS_AI_ENABLED'] = env.ai;
    rmSync(bin, { recursive: true, force: true });
});

afterAll(closeTestDb);

describe('in-process agent run', () => {
    it('stores its transcript with secret values masked', { timeout: 60_000 }, async () => {
        const runId = await spawnAgentRun({ agentId: 'agent-coder', issueType: null, issueId: null });
        const row = await vi.waitFor(
            async () => {
                const r = await testDb.selectFrom('agent_runs').select(['status', 'output_text']).where('id', '=', runId).executeTakeFirstOrThrow();
                if (r.status === 'queued' || r.status === 'in_progress') throw new Error('still running');
                return r;
            },
            { timeout: 50_000, interval: 200 },
        );
        expect(row.output_text).toContain('token *** here');
        expect(row.output_text).not.toContain('ghp_orgsecret123');
    });
});
