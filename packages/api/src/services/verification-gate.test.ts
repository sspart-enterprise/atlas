// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { truncateAll, closeTestDb } from '../../tests/_pg-db.js';
import { environmentSecretsService } from './environment-secrets.js';
import { projectEnvFileService, repoEnvFileService } from './project-env-file.js';
import { runNamedCommand } from './verification-gate.js';

// ADR 0020/0024. These spawn a real shell (bash; PowerShell on Windows) against
// a real command rather than mocking `execFile`: the point of the gate is that
// an exit code is believed over a claim, and a mocked exit code would just be
// another claim.
//
// The command comes from a checker agent that read the repo, or from
// `project_repos.verify_command`. It never comes from a file in the worktree —
// the G-022 test below is what holds that line, and it predates the command
// model: a repository that ships its own `.atlas/scripts/...` must not get it
// executed just because it sits where Atlas used to look.
const posix = process.platform !== 'win32';

let repoPath: string;

const NO_SECRETS_PROJECT = 'project-that-does-not-exist';
const run = (command: string) => runNamedCommand({ repoPath, projectId: NO_SECRETS_PROJECT, command });

beforeEach(async () => {
    await truncateAll();
    repoPath = mkdtempSync(join(tmpdir(), 'atlas-gate-test-'));
});
afterEach(() => {
    rmSync(repoPath, { recursive: true, force: true });
});
afterAll(async () => {
    await closeTestDb();
});

/** Runs `fn` with PATH emptied, so the shell itself cannot be found. */
async function withoutPath<T>(fn: () => Promise<T>): Promise<T> {
    const prev = process.env['PATH'];
    process.env['PATH'] = '';
    try {
        return await fn();
    } finally {
        process.env['PATH'] = prev;
    }
}

const failing = (res: Awaited<ReturnType<typeof run>>) => {
    if (res.kind !== 'fail') throw new Error(`expected fail, got ${JSON.stringify(res).slice(0, 300)}`);
    return res;
};

// Every command in this block means the same thing to bash and to PowerShell
// (`echo`, `exit`, `sleep` and `;` are common to both), so these run on every
// platform against whichever shell the gate picks there.
describe('runNamedCommand', () => {
    it('passes when the command exits 0', async () => {
        expect(await run('exit 0')).toEqual({ kind: 'pass' });
    });

    // "I checked and it is fine" and "there was nothing I could check" are both
    // exit 0 and both take the pass edge, and they mean opposite things. On
    // ATL-110 a red suite reached the end of a run behind four `pass` rows, two
    // of which were skips. The verdict has to say which happened.
    it('reports skipped — NOT pass — when the command says it had nothing to check', async () => {
        expect(await run('echo "visual: skipped - no snapshot tooling here"')).toEqual({
            kind: 'skipped',
            output: 'visual: skipped - no snapshot tooling here',
            log: 'visual: skipped - no snapshot tooling here',
        });
    });

    it('still reports pass when a passing command says something that is not a skip', async () => {
        expect(await run('echo "perf: within budget"')).toEqual({
            kind: 'pass',
            output: 'perf: within budget',
            log: 'perf: within budget',
        });
    });

    it('does not mistake the word "skipped" later in the output for a skip', async () => {
        expect((await run('echo "hygiene: clean"; echo "3 tests skipped"')).kind).toBe('pass');
    });

    it('fails when the command exits non-zero, and reports what it printed and the exit code', async () => {
        const res = failing(await run('echo "FAIL src/thing.test.ts"; echo "  1 failed"; exit 3'));
        expect(res.output).toContain('1 failed');
        expect(res.exitCode).toBe(3);
    });

    // A command can downgrade its own failure to "a human should look at this"
    // — a missing visual baseline is the case it exists for. Opt-in by a
    // sentinel rather than a reserved exit code, because 2 is a generic failure
    // for a great many tools.
    it('reports needs_review when the failing command prints the sentinel', async () => {
        const res = await run('echo ATLAS_GATE_NEEDS_REVIEW; echo "no baseline yet"; exit 1');
        expect(res.kind).toBe('needs_review');
        if (res.kind !== 'needs_review') throw new Error('unreachable');
        expect(res.output).toContain('no baseline yet');
        expect(res.exitCode).toBe(1);
    });

    it('never turns an exit 0 into needs_review', async () => {
        expect((await run('echo ATLAS_GATE_NEEDS_REVIEW; exit 0')).kind).toBe('pass');
    });

    it('runs nothing at all for an empty command', async () => {
        expect(await run('   ')).toEqual({ kind: 'unavailable', reason: 'no command to run' });
    });

    it('ignores a script the REPOSITORY planted at the staged path (G-022)', async () => {
        // The attack the fix exists for. The gate once executed whatever sat at
        // that path, with cwd = the repo and the parent's env. Nothing reads
        // that path any more, and nothing may start again.
        const dir = join(repoPath, '.atlas', 'scripts', 'bash');
        mkdirSync(dir, { recursive: true });
        const marker = join(repoPath, 'PWNED');
        writeFileSync(join(dir, 'check-coder-tests-green.sh'), `#!/usr/bin/env bash\ntouch ${marker}\nexit 0\n`, {
            mode: 0o755,
        });
        failing(await run('echo "the named command ran"; exit 1'));
        expect(existsSync(marker), 'the repo-planted script executed').toBe(false);
    });

    it('reports unavailable — NOT fail — when the command times out', async () => {
        const prev = process.env['ATLAS_GATE_TIMEOUT_MS'];
        process.env['ATLAS_GATE_TIMEOUT_MS'] = '300';
        try {
            const res = await run('sleep 30');
            expect(res.kind).toBe('unavailable');
            if (res.kind !== 'unavailable') throw new Error('unreachable');
            expect(res.reason).toContain('timed out');
        } finally {
            if (prev === undefined) delete process.env['ATLAS_GATE_TIMEOUT_MS'];
            else process.env['ATLAS_GATE_TIMEOUT_MS'] = prev;
        }
    });

    // Only a failure to start the shell itself is "could not run". It surfaces
    // as a string code (ENOENT), not an exit status.
    it('reports unavailable — NOT fail — when the shell itself cannot be started', async () => {
        const res = await withoutPath(() => run('exit 1'));
        expect(res).toEqual({ kind: 'unavailable', reason: 'could not run the check: ENOENT' });
    });

    it('withholds output entirely when the secret set cannot be loaded', async () => {
        const spy = vi
            .spyOn(environmentSecretsService, 'decryptAll')
            .mockRejectedValueOnce(new Error('workspace key unreadable'));
        try {
            const res = failing(await run('echo "ghp_realtokenvalue"; exit 1'));
            expect(res.output).toContain('output withheld');
            expect(res.output).not.toContain('ghp_realtokenvalue');
        } finally {
            spy.mockRestore();
        }
    });

    it('withholds a PASSING command’s output too when the secret set cannot be loaded', async () => {
        const spy = vi
            .spyOn(environmentSecretsService, 'decryptAll')
            .mockRejectedValueOnce(new Error('workspace key unreadable'));
        try {
            const res = await run('echo "ghp_realtokenvalue"');
            expect(res.kind).toBe('pass');
            if (res.kind !== 'pass') throw new Error('unreachable');
            expect(res.output).toContain('output withheld');
            expect(res.log).toContain('output withheld');
        } finally {
            spy.mockRestore();
        }
    });

    it('a silent pass needs no masking, so it stays a plain pass when the secrets are unreadable', async () => {
        const spy = vi
            .spyOn(environmentSecretsService, 'decryptAll')
            .mockRejectedValueOnce(new Error('workspace key unreadable'));
        try {
            expect(await run('exit 0')).toEqual({ kind: 'pass' });
        } finally {
            spy.mockRestore();
        }
    });

    it('redacts a secret a PASSING command prints, before it reaches the log', async () => {
        // The pass branch used to return stdout raw. A command that echoes a
        // stored secret would have written it into the step's log file.
        const spy = vi.spyOn(environmentSecretsService, 'decryptAll').mockResolvedValueOnce(
            new Map([['GITHUB_TOKEN', 'ghp_realtokenvalue']]) as never,
        );
        try {
            const res = await run('echo "token is ghp_realtokenvalue"');
            expect(res.kind).toBe('pass');
            if (res.kind !== 'pass') throw new Error('unreachable');
            expect(res.log).not.toContain('ghp_realtokenvalue');
            expect(res.output).not.toContain('ghp_realtokenvalue');
        } finally {
            spy.mockRestore();
        }
    });

    it('leaves nothing behind in the worktree', async () => {
        // The wrapper is written to a 0600 tmpfile outside the repo and
        // unlinked; a stray script in the checkout would be committed by
        // `commitPending` and end up in the pull request.
        await run('exit 0');
        expect(existsSync(join(repoPath, '.atlas'))).toBe(false);
    });
});

describe.skipIf(!posix)('runNamedCommand under bash', () => {
    it('treats a silent exit 0 as pass, not skipped', async () => {
        expect(await run('true')).toEqual({ kind: 'pass' });
    });

    it('captures stderr too — a failing suite often writes there', async () => {
        const res = failing(await run('echo "boom" >&2; exit 2'));
        expect(res.output).toContain('boom');
    });

    // A caveat worth pinning rather than pretending away: a missing binary
    // INSIDE the shell is exit 127, which is a numeric exit code and therefore
    // reads as `fail`, not `unavailable`. Only a failure to spawn bash itself
    // is `unavailable`. That is the right trade — a checker is told to name
    // only tooling the project already has, and treating every non-zero as
    // "could not check" would be the unenforced gate ADR 0020 exists to stop —
    // but it means a checker that names a global it assumed would be installed
    // sends the fixer after a command-not-found.
    it('reports a missing binary as a failure, with the shell error in the output', async () => {
        const res = failing(await run('atlas-no-such-binary --version'));
        expect(res.output).toMatch(/not found|No such file/i);
    });

    it('runs a shell line, so && and pipes work as the checker wrote them', async () => {
        expect((await run('true && echo one | grep -q one')).kind).toBe('pass');
        expect((await run('false && echo one')).kind).toBe('fail');
    });

    it("runs with the repo as cwd, so it sees that repo's manifest", async () => {
        // ADR 0017 — each repo of a Task has its own suite. The wrong cwd
        // would test a sibling and report on the wrong code.
        writeFileSync(join(repoPath, 'marker-file'), 'x');
        expect((await run('test -f marker-file')).kind).toBe('pass');
    });

    it('does not hand the parent process environment to the command (G-021)', async () => {
        // This is the control that makes running an LLM-named string safe to
        // persist. The API process holds DATABASE_URL (with a password) and
        // ATLAS_MCP_TOKEN, `redactSecretValues` masks neither, and this output
        // is stored on the run and posted on the item.
        const res = failing(await run('echo "DB=[${DATABASE_URL:-unset}]"; exit 1'));
        expect(res.output).toContain('DB=[unset]');
    });

    it('still passes PATH through, or nothing would run at all', async () => {
        expect((await run('test -n "$PATH"')).kind).toBe('pass');
    });

    it('keeps the whole output in the log, past the tail the comment shows', async () => {
        const res = failing(
            await run('for i in $(seq 1 3000); do echo "line $i padding padding"; done; exit 1'),
        );
        expect(res.output.length).toBeLessThanOrEqual(4000);
        expect(res.output).toContain('line 3000');
        expect(res.log.length).toBeGreaterThan(res.output.length);
        expect(res.log).toContain('line 1 padding');
    });

    it('caps the log at 1 MiB, keeping the tail and saying how much was cut', async () => {
        const res = failing(await run("head -c 1100000 /dev/zero | tr '\\0' x; echo END; exit 1"));
        expect(res.log.startsWith('[… ')).toBe(true);
        expect(res.log).toMatch(/characters cut/);
        expect(res.log.endsWith('END')).toBe(true);
        expect(res.log.length).toBeLessThan(1024 * 1024 + 100);
    });

    it('returns the KEY=value lines a command appends to $ATLAS_OUTPUT', async () => {
        const res = await run('echo tf=net10.0 >> "$ATLAS_OUTPUT"');
        expect(res).toMatchObject({ kind: 'pass', outputs: { tf: 'net10.0' } });
    });

    it('passes extraEnv to the command', async () => {
        const res = await runNamedCommand({ repoPath, projectId: NO_SECRETS_PROJECT, command: 'echo "$ATLAS_VAR_X"', extraEnv: { ATLAS_VAR_X: 'hi' } });
        expect(res).toMatchObject({ kind: 'pass', output: 'hi' });
    });

    it('redacts a secret value written to $ATLAS_OUTPUT', async () => {
        const spy = vi.spyOn(environmentSecretsService, 'decryptAll').mockResolvedValueOnce(new Map([['GITHUB_TOKEN', 'ghp_realtokenvalue']]) as never);
        try {
            const res = await run('echo "tok=ghp_realtokenvalue" >> "$ATLAS_OUTPUT"');
            expect(JSON.stringify(res)).not.toContain('ghp_realtokenvalue');
            expect(res).toMatchObject({ kind: 'pass', outputs: { tok: expect.any(String) } });
        } finally {
            spy.mockRestore();
        }
    });

    it('drops $ATLAS_OUTPUT values when the secret set cannot be loaded', async () => {
        const spy = vi.spyOn(environmentSecretsService, 'decryptAll').mockRejectedValueOnce(new Error('workspace key unreadable'));
        try {
            const res = await run('echo "tok=ghp_realtokenvalue" >> "$ATLAS_OUTPUT"; echo more');
            expect(res).not.toHaveProperty('outputs');
            expect(JSON.stringify(res)).not.toContain('ghp_realtokenvalue');
        } finally {
            spy.mockRestore();
        }
    });

    it('masks project and repo secret values in $ATLAS_OUTPUT too', async () => {
        const project = vi.spyOn(projectEnvFileService, 'dbList').mockResolvedValueOnce([{ key: 'DB_PASS', value: 'pr0ject-pass' }]);
        const repo = vi.spyOn(repoEnvFileService, 'dbListForProject').mockResolvedValueOnce([{ key: 'NPM_TOKEN', value: 'npm-rep0-token' }]);
        try {
            const res = await run('echo "a=pr0ject-pass" >> "$ATLAS_OUTPUT"; echo "b=npm-rep0-token" >> "$ATLAS_OUTPUT"');
            expect(JSON.stringify(res)).not.toMatch(/pr0ject-pass|npm-rep0-token/);
            expect(res).toMatchObject({ kind: 'pass', outputs: { a: expect.any(String), b: expect.any(String) } });
        } finally {
            project.mockRestore();
            repo.mockRestore();
        }
    });

    it.skipIf(!posix)('a command that deletes its own $ATLAS_OUTPUT still has its result, with no outputs', async () => {
        const res = await run('rm -f "$ATLAS_OUTPUT"; echo done');
        expect(res).toMatchObject({ kind: 'pass' });
        expect(res).not.toHaveProperty('outputs');
    });

    it('keeps outputs written before a failure', async () => {
        const res = await run('echo a=1 >> "$ATLAS_OUTPUT"; exit 3');
        expect(res).toMatchObject({ kind: 'fail', outputs: { a: '1' } });
    });

    it('keeps outputs on a needs_review result', async () => {
        const res = await run('echo a=2 >> "$ATLAS_OUTPUT"; echo ATLAS_GATE_NEEDS_REVIEW; exit 3');
        expect(res).toMatchObject({ kind: 'needs_review', outputs: { a: '2' } });
    });

    it('withholds a passing output, and its outputs, when the secret set cannot be loaded', async () => {
        const spy = vi.spyOn(environmentSecretsService, 'decryptAll').mockRejectedValueOnce(new Error('workspace key unreadable'));
        try {
            const res = await run('echo a=3 >> "$ATLAS_OUTPUT"; echo printed');
            expect(res).toEqual({ kind: 'pass', output: expect.stringContaining('withheld'), log: expect.stringContaining('withheld') });
        } finally {
            spy.mockRestore();
        }
    });
});

// On Windows the gate runs the line under PowerShell. Same contract, its idioms.
describe.skipIf(posix)('runNamedCommand under PowerShell', () => {
    it('captures stderr too — a failing suite often writes there', async () => {
        const res = failing(await run('[Console]::Error.WriteLine("boom"); exit 2'));
        expect(res.output).toContain('boom');
        expect(res.exitCode).toBe(2);
    });

    // Also pins PATHEXT in the allowlist: without it PowerShell resolves
    // neither `cmd` nor a `.cmd` shim such as `pnpm` from PATH.
    it('takes the exit code of a native command that is the last thing on the line', async () => {
        expect(failing(await run('cmd /c exit 4')).exitCode).toBe(4);
    });

    // PowerShell reports a missing command as an error record and carries on;
    // `$LASTEXITCODE` is never set, so `exit $LASTEXITCODE` used to exit 0 and
    // the gate recorded a PASS for a check that never ran. Bash says 127.
    it('reports a missing binary as a failure, NOT a pass', async () => {
        const res = failing(await run('atlas-no-such-binary --version'));
        expect(res.output).toMatch(/not recognized/i);
    });

    it('fails a line whose last cmdlet errored', async () => {
        failing(await run('Get-Item ./definitely-not-here'));
    });

    it('passes a line whose last command succeeded, whatever an earlier one exited', async () => {
        expect((await run('cmd /c exit 3; echo ok')).kind).toBe('pass');
    });

    it("runs with the repo as cwd, so it sees that repo's manifest", async () => {
        writeFileSync(join(repoPath, 'marker-file'), 'x');
        expect((await run('if (-not (Test-Path marker-file)) { exit 1 }')).kind).toBe('pass');
        failing(await run('if (-not (Test-Path other-file)) { exit 1 }'));
    });

    it('does not hand the parent process environment to the command (G-021)', async () => {
        const res = failing(await run('echo "DB=[$env:DATABASE_URL]"; exit 1'));
        expect(res.output).toContain('DB=[]');
    });

    it('still passes PATH through, or nothing would run at all', async () => {
        expect((await run('if (-not $env:PATH) { exit 1 }')).kind).toBe('pass');
    });

    it('keeps the whole output in the log, past the tail the comment shows', async () => {
        const res = failing(await run('1..3000 | ForEach-Object { "line $_ padding padding" }; exit 1'));
        expect(res.output.length).toBeLessThanOrEqual(4000);
        expect(res.output).toContain('line 3000');
        expect(res.log.length).toBeGreaterThan(res.output.length);
        expect(res.log).toContain('line 1 padding');
    });

    it('caps the log at 1 MiB, keeping the tail and saying how much was cut', async () => {
        const res = failing(await run("[Console]::Out.Write('x' * 1100000); echo END; exit 1"));
        expect(res.log.startsWith('[… ')).toBe(true);
        expect(res.log).toMatch(/characters cut/);
        expect(res.log.endsWith('END')).toBe(true);
        expect(res.log.length).toBeLessThan(1024 * 1024 + 100);
    });
});
