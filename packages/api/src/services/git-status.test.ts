// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, vi } from 'vitest';

// Must be declared before vi.mock factories run.
const execFileMock = vi.fn();

vi.mock('node:child_process', () => ({
    execFile: (
        bin: string,
        args: string[],
        opts: unknown,
        cb: (err: unknown, res?: { stdout: string; stderr: string }) => void,
    ) => {
        try {
            const res = execFileMock(bin, args, opts);
            if (res && typeof res === 'object' && 'then' in res) {
                (res as Promise<{ stdout: string; stderr: string }>).then(
                    (r) => cb(null, r),
                    (err) => cb(err),
                );
            } else {
                cb(null, res as { stdout: string; stderr: string });
            }
        } catch (err) {
            cb(err);
        }
    },
}));

vi.mock('./git-env.js', () => ({
    // Return an env that reflects the gitConfigPath arg so callers that
    // pass a tmpfile path (Batch 3 auth-off-argv fix) can be asserted on.
    gitInvokeEnv: vi.fn((gitConfigPath: string | null) =>
        gitConfigPath ? { GIT_CONFIG_GLOBAL: gitConfigPath } : {},
    ),
}));

const creds = vi.hoisted(() => ({
    get: vi.fn(),
    getToken: vi.fn(),
}));
vi.mock('./credentials.js', () => ({ credentialsService: creds }));

import { readFileSync, existsSync } from 'node:fs';
import { getProjectGitStatus } from './git-status.js';

const URL = 'https://gitlab.example.com/acme/web.git';

// Helper: returns a sync result object for execFileMock.
const ok = (stdout: string): { stdout: string; stderr: string } => ({ stdout, stderr: '' });

// Helper: returns a rejected promise to simulate exec failure.
const fail = (msg = 'git error'): Promise<never> => Promise.reject(new Error(msg));

describe('getProjectGitStatus', () => {
    beforeEach(() => {
        execFileMock.mockReset();
        creds.get.mockResolvedValue({ id: 'cred-1', host: 'gitlab', kind: 'pat', username: 'oauth2' });
        creds.getToken.mockResolvedValue('glpat-secret');
    });

    it('returns correct status when authB64 is null (no fetch call)', async () => {
        // No fetch — 4 calls: rev-parse HEAD, rev-parse origin/branch, rev-list, status
        execFileMock
            .mockReturnValueOnce(ok('abc1234\n'))   // rev-parse --short HEAD
            .mockReturnValueOnce(ok('def5678\n'))   // rev-parse --short origin/main
            .mockReturnValueOnce(ok('3\n'))          // rev-list --count HEAD..origin/main
            .mockReturnValueOnce(ok(''));            // status --porcelain (clean)

        const result = await getProjectGitStatus('/repo', 'main', null, URL);

        expect(result).toEqual({
            localHead: 'abc1234',
            remoteHead: 'def5678',
            behind: 3,
            uncommitted: 0,
        });

        // Verify fetch was NOT called.
        const calls: [string, string[]][] = execFileMock.mock.calls as [string, string[]][];
        const fetchCall = calls.find(([, args]) => args.includes('fetch'));
        expect(fetchCall).toBeUndefined();
    });

    it('fetches with the credential scoped to the repo host, via GIT_CONFIG_GLOBAL, never on argv', async () => {
        let config = '';
        execFileMock.mockImplementationOnce((_bin: string, _args: string[], opts: { env: Record<string, string> }) => {
            config = readFileSync(opts.env['GIT_CONFIG_GLOBAL']!, 'utf8');
            return ok('');
        });
        execFileMock
            .mockReturnValueOnce(ok('aaa0001\n'))
            .mockReturnValueOnce(ok('bbb0002\n'))
            .mockReturnValueOnce(ok('1\n'))
            .mockReturnValueOnce(ok('M file.ts\n'));

        const result = await getProjectGitStatus('/repo', 'main', 'cred-1', URL);

        expect(result).toEqual({ localHead: 'aaa0001', remoteHead: 'bbb0002', behind: 1, uncommitted: 1 });
        expect(creds.getToken).toHaveBeenCalledWith('cred-1', URL);
        const calls = execFileMock.mock.calls as [string, string[], { env: Record<string, string> }][];
        const [, fetchArgs, fetchOpts] = calls.find(([, args]) => args.includes('fetch'))!;
        expect(fetchArgs.join(' ')).not.toMatch(/extraheader|glpat-secret|b2F1dGgy/);
        // A bare [http] section would send the token to whatever origin points at.
        expect(config).toContain('[http "https://gitlab.example.com/"]');
        expect(config).not.toMatch(/^\[http\]$/m);
        const b64 = Buffer.from('oauth2:glpat-secret').toString('base64');
        expect(config).toContain(`AUTHORIZATION: basic ${b64}`);
        // Cleaned up after the call.
        expect(existsSync(fetchOpts.env['GIT_CONFIG_GLOBAL']!)).toBe(false);
    });

    it('skips the fetch when the credential cannot be used', async () => {
        creds.getToken.mockRejectedValueOnce(new Error('mint failed'));
        execFileMock
            .mockReturnValueOnce(ok('a\n'))
            .mockReturnValueOnce(ok('b\n'))
            .mockReturnValueOnce(ok('0\n'))
            .mockReturnValueOnce(ok(''));
        await expect(getProjectGitStatus('/repo', 'main', 'cred-1', URL)).resolves.toMatchObject({ localHead: 'a' });
        const calls = execFileMock.mock.calls as [string, string[]][];
        expect(calls.some(([, args]) => args.includes('fetch'))).toBe(false);
    });

    it('swallows fetch errors and continues', async () => {
        // fetch rejects — but the function should still return status.
        execFileMock
            .mockReturnValueOnce(fail('network unreachable'))  // fetch fails
            .mockReturnValueOnce(ok('ccc0003\n'))              // rev-parse HEAD
            .mockReturnValueOnce(ok('ddd0004\n'))              // rev-parse origin/main
            .mockReturnValueOnce(ok('0\n'))                    // rev-list
            .mockReturnValueOnce(ok(''));                      // status --porcelain

        await expect(
            getProjectGitStatus('/repo', 'main', 'cred-1', URL),
        ).resolves.toMatchObject({ localHead: 'ccc0003' });
    });

    it('falls back to empty remoteHead when rev-parse origin/<branch> fails', async () => {
        execFileMock
            .mockReturnValueOnce(ok('eee0005\n'))   // rev-parse HEAD
            .mockReturnValueOnce(fail('unknown ref'))// rev-parse origin/main → caught
            .mockReturnValueOnce(ok('2\n'))          // rev-list
            .mockReturnValueOnce(ok(''));            // status --porcelain

        const result = await getProjectGitStatus('/repo', 'main', null, URL);

        expect(result.remoteHead).toBe('');
        expect(result.localHead).toBe('eee0005');
    });

    it('falls back to behind=0 when rev-list fails', async () => {
        execFileMock
            .mockReturnValueOnce(ok('fff0006\n'))    // rev-parse HEAD
            .mockReturnValueOnce(ok('ggg0007\n'))    // rev-parse origin/main
            .mockReturnValueOnce(fail('bad rev'))    // rev-list → caught
            .mockReturnValueOnce(ok(''));             // status --porcelain

        const result = await getProjectGitStatus('/repo', 'main', null, URL);

        expect(result.behind).toBe(0);
    });

    it('counts uncommitted lines correctly when porcelain has multiple entries', async () => {
        const porcelain = ' M packages/api/src/foo.ts\n?? packages/web/src/bar.ts\n';
        execFileMock
            .mockReturnValueOnce(ok('hhh0008\n'))   // rev-parse HEAD
            .mockReturnValueOnce(ok('iii0009\n'))   // rev-parse origin/main
            .mockReturnValueOnce(ok('0\n'))          // rev-list
            .mockReturnValueOnce(ok(porcelain));    // status --porcelain

        const result = await getProjectGitStatus('/repo', 'main', null, URL);

        expect(result.uncommitted).toBe(2);
    });

    it('reports behind=0 when behindRes stdout is an empty string (NaN → 0)', async () => {
        execFileMock
            .mockReturnValueOnce(ok('jjj0010\n'))   // rev-parse HEAD
            .mockReturnValueOnce(ok('kkk0011\n'))   // rev-parse origin/main
            .mockReturnValueOnce(ok('\n'))           // rev-list → Number('') === NaN → 0
            .mockReturnValueOnce(ok(''));            // status --porcelain

        const result = await getProjectGitStatus('/repo', 'main', null, URL);

        expect(result.behind).toBe(0);
    });

    it('counts zero uncommitted when porcelain output is only blank lines', async () => {
        execFileMock
            .mockReturnValueOnce(ok('lll0012\n'))
            .mockReturnValueOnce(ok('mmm0013\n'))
            .mockReturnValueOnce(ok('0\n'))
            .mockReturnValueOnce(ok('\n\n'));  // two blank lines → zero after filter

        const result = await getProjectGitStatus('/repo', 'main', null, URL);

        expect(result.uncommitted).toBe(0);
    });
});
