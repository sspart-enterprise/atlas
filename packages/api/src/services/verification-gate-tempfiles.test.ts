// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The two temp files `runNamedCommand` writes (the wrapper script and the
// `$ATLAS_OUTPUT` file) are removed even when writing one of them throws.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as FsPromises from 'node:fs/promises';

const written: string[] = [];
const removed: string[] = [];
let failOn: RegExp | null = null;

vi.mock('node:fs/promises', async (importOriginal) => {
    const real = await importOriginal<typeof FsPromises>();
    return {
        ...real,
        writeFile: vi.fn(async (path: string, ...rest: unknown[]) => {
            written.push(path);
            if (failOn?.test(path)) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
            return (real.writeFile as (...a: unknown[]) => Promise<void>)(path, ...rest);
        }),
        unlink: vi.fn(async (path: string) => {
            removed.push(path);
            return real.unlink(path);
        }),
    };
});

const { runNamedCommand } = await import('./verification-gate.js');

afterEach(() => {
    written.length = 0;
    removed.length = 0;
    failOn = null;
});

describe('runNamedCommand temp files', () => {
    it('removes the script when writing the $ATLAS_OUTPUT file throws', async () => {
        failOn = /atlas-out-/;
        await expect(runNamedCommand({ repoPath: process.cwd(), projectId: 'p1', command: 'true' })).rejects.toThrow(/ENOSPC/);
        expect(written).toHaveLength(2);
        expect(removed.sort()).toEqual([...written].sort());
    });

    it('removes both files when writing the script throws', async () => {
        failOn = /atlas-gate-/;
        await expect(runNamedCommand({ repoPath: process.cwd(), projectId: 'p1', command: 'true' })).rejects.toThrow(/ENOSPC/);
        expect(written).toHaveLength(1);
        expect(removed).toHaveLength(2);
        expect(removed.some((p) => /atlas-out-/.test(p))).toBe(true);
    });
});
