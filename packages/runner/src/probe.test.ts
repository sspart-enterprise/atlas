import type * as ChildProcess from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The CLIs on this machine are faked: which ones exist is the input under test.
const h = vi.hoisted(() => ({ present: new Set<string>(), ghLoggedIn: true, calls: [] as Array<{ bin: string; shell: boolean }> }));
vi.mock('node:child_process', async (importOriginal) => {
    const real = await importOriginal<typeof ChildProcess>();
    const { promisify } = await import('node:util');
    const execFile = Object.assign(() => undefined, {
        [promisify.custom]: async (bin: string, args: string[], opts: { shell: boolean }) => {
            h.calls.push({ bin, shell: opts.shell });
            if (!h.present.has(bin)) throw new Error(`${bin}: not found`);
            if (args[0] === 'auth') {
                if (!h.ghLoggedIn) throw new Error('not logged in');
                return { stdout: '', stderr: '' };
            }
            return { stdout: `${bin} version 1.2.3\r\nsecond line\n`, stderr: '' };
        },
    });
    return { ...real, execFile };
});

const { probeCapabilities } = await import('./probe.js');
const realPlatform = process.platform;
afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    h.calls.length = 0;
});

describe('probeCapabilities', () => {
    it('reports every CLI it finds, their first version line and the gh login', async () => {
        h.present = new Set(['git', 'gh', 'claude', 'copilot']);
        h.ghLoggedIn = true;
        expect(await probeCapabilities(true)).toEqual({
            git: true,
            gh: true,
            claude: true,
            copilot: true,
            ollama: true,
            versions: { git: 'git version 1.2.3', gh: 'gh version 1.2.3', claude: 'claude version 1.2.3', copilot: 'copilot version 1.2.3' },
            logged_in: { gh: true },
            simulated: false,
        });
        expect(h.calls.every((c) => c.shell === (realPlatform === 'win32'))).toBe(true);
    });

    it('marks gh logged out, and missing CLIs as absent with no login to check', async () => {
        Object.defineProperty(process, 'platform', { value: realPlatform === 'win32' ? 'linux' : 'win32' });
        h.present = new Set(['git', 'gh']);
        h.ghLoggedIn = false;
        expect(await probeCapabilities(false)).toMatchObject({ gh: true, claude: false, ollama: false, logged_in: { gh: false }, simulated: true, versions: { git: 'git version 1.2.3', gh: 'gh version 1.2.3' } });
        h.present = new Set();
        expect(await probeCapabilities(false)).toMatchObject({ git: false, gh: false, logged_in: { gh: null }, versions: {} });
    });
});
