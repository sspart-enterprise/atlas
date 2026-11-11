import type * as ChildProcess from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The CLIs on this machine are faked: which ones exist is the input under test.
const h = vi.hoisted(() => ({ present: new Set<string>(), ghLoggedIn: true, glabLoggedIn: true, calls: [] as Array<{ bin: string; shell: boolean }> }));
vi.mock('node:child_process', async (importOriginal) => {
    const real = await importOriginal<typeof ChildProcess>();
    const { promisify } = await import('node:util');
    const execFile = Object.assign(() => undefined, {
        [promisify.custom]: async (file: string, fileArgs: string[], opts: { shell: boolean }) => {
            // Shell + an args array is deprecated (DEP0190): a shell call gets one command line and no args.
            if (opts.shell && fileArgs.length) throw new Error('shell with an args array');
            const [bin = '', ...args] = opts.shell ? file.split(' ') : [file, ...fileArgs];
            h.calls.push({ bin, shell: opts.shell });
            if (!h.present.has(bin)) throw new Error(`${bin}: not found`);
            if (args[0] === 'auth') {
                if (!(bin === 'glab' ? h.glabLoggedIn : h.ghLoggedIn)) throw new Error('not logged in');
                return { stdout: '', stderr: '' };
            }
            return { stdout: `${bin} version 1.2.3\r\nsecond line\n`, stderr: '' };
        },
    });
    return { ...real, execFile };
});

const { probeCapabilities, shellSpawn } = await import('./probe.js');
const realPlatform = process.platform;
const saved = { ...process.env };
afterEach(() => {
    process.env = { ...saved };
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
            glab: false,
            claude: true,
            copilot: true,
            ollama: true,
            codex: false,
            versions: { git: 'git version 1.2.3', gh: 'gh version 1.2.3', claude: 'claude version 1.2.3', copilot: 'copilot version 1.2.3' },
            logged_in: { gh: true, glab: null },
            simulated: false,
        });
        expect(h.calls.every((c) => c.shell === (realPlatform === 'win32'))).toBe(true);
    });

    it('marks gh logged out, and missing CLIs as absent with no login to check', async () => {
        Object.defineProperty(process, 'platform', { value: realPlatform === 'win32' ? 'linux' : 'win32' });
        h.present = new Set(['git', 'gh']);
        h.ghLoggedIn = false;
        expect(await probeCapabilities(false)).toMatchObject({ gh: true, claude: false, ollama: false, logged_in: { gh: false, glab: null }, simulated: true, versions: { git: 'git version 1.2.3', gh: 'gh version 1.2.3' } });
        h.present = new Set();
        expect(await probeCapabilities(false)).toMatchObject({ git: false, gh: false, glab: false, logged_in: { gh: null, glab: null }, versions: {} });
    });

    it('f) reports glab and its login separately from gh', async () => {
        h.present = new Set(['git', 'gh', 'glab']);
        h.ghLoggedIn = true;
        h.glabLoggedIn = false;
        expect(await probeCapabilities(true)).toMatchObject({ gh: true, glab: true, logged_in: { gh: true, glab: false }, versions: { glab: 'glab version 1.2.3' } });
        h.glabLoggedIn = true;
        expect((await probeCapabilities(true)).logged_in).toEqual({ gh: true, glab: true });
    });

    it('probes the CLI binaries the runner is configured to spawn', async () => {
        process.env['ATLAS_CLAUDE_BINARY'] = 'C:/tools/claude.cmd';
        process.env['ATLAS_COPILOT_BINARY'] = 'C:/tools/copilot.cmd';
        h.present = new Set(['C:/tools/claude.cmd', 'C:/tools/copilot.cmd']);
        expect(await probeCapabilities(true)).toMatchObject({ claude: true, copilot: true, ollama: true });
    });

    it('reports codex when its binary answers --version, honouring ATLAS_CODEX_BINARY', async () => {
        process.env['ATLAS_CODEX_BINARY'] = '/opt/codex/bin/codex';
        h.present = new Set(['/opt/codex/bin/codex', 'codex']);
        const caps = await probeCapabilities(true);
        expect(caps.codex).toBe(true);
        expect(caps.versions['codex']).toBe('/opt/codex/bin/codex version 1.2.3');
        expect(caps.claude).toBe(false);
        expect(h.calls.some((c) => c.bin === 'codex')).toBe(false);
    });
});

describe('shellSpawn', () => {
    it('on Windows quotes arguments that cmd.exe would split or interpret', () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        expect(shellSpawn('C:/Program Files/claude.cmd', ['--version', 'a"b'])).toEqual({
            file: '"C:/Program Files/claude.cmd" --version "a\\"b"',
            args: [],
            shell: true,
        });
    });
});
