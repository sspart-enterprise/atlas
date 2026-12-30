// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type * as ChildProcess from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The CLIs on this machine are faked: which ones exist is the input under test.
const h = vi.hoisted(() => ({
    present: new Set<string>(),
    ghLoggedIn: true,
    glabLoggedIn: true,
    calls: [] as Array<{ bin: string; verbatim: boolean; args: string[] }>,
    /** A tool found only when the spawn's PATH carries this folder (the env file's PATH). */
    onEnvPath: new Map<string, string>(),
    /** A tool that prints its version on stderr (`java -version`). */
    stderrOnly: new Set<string>(),
    /** A tool whose version line is this text. */
    custom: new Map<string, string>(),
    /** On PATH but exits non-zero, like the macOS `java` stub ("Unable to locate a Java Runtime"). */
    stubs: new Set<string>(),
}));
vi.mock('node:child_process', async (importOriginal) => {
    const real = await importOriginal<typeof ChildProcess>();
    const { promisify } = await import('node:util');
    const execFile = Object.assign(() => undefined, {
        [promisify.custom]: async (file: string, fileArgs: string[], opts: { windowsVerbatimArguments: boolean; env?: NodeJS.ProcessEnv }) => {
            // On Windows cmd.exe gets one verbatim command line: `/d /v:off /s /c "<line>"`.
            const line = opts.windowsVerbatimArguments ? (fileArgs[0] ?? '').replace(/^\/d \/v:off \/s \/c "(.*)"$/s, '$1') : null;
            const [bin = '', ...args] = line !== null ? line.split(' ') : [file, ...fileArgs];
            h.calls.push({ bin, verbatim: opts.windowsVerbatimArguments, args });
            if (h.stubs.has(bin)) throw Object.assign(new Error('Unable to locate a Java Runtime.'), { code: 1 });
            const dir = h.onEnvPath.get(bin);
            if (!h.present.has(bin) && !(dir && opts.env?.['PATH']?.split(':').includes(dir))) throw new Error(`${bin}: not found`);
            if (args[0] === 'auth') {
                if (!(bin === 'glab' ? h.glabLoggedIn : h.ghLoggedIn)) throw new Error('not logged in');
                return { stdout: '', stderr: '' };
            }
            const text = h.custom.get(bin) ?? `${bin} version 1.2.3\r\nsecond line\n`;
            return h.stderrOnly.has(bin) ? { stdout: '\n', stderr: text } : { stdout: text, stderr: '' };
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
    h.onEnvPath.clear();
    h.stderrOnly.clear();
    h.custom.clear();
    h.stubs.clear();
});

/** The keys every probe reports beyond the CLIs (W10 gemini, W11 toolchains, logins and env). */
const noLogins = { claude: null, codex: null, copilot: null, gemini: null, opencode: null };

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
            gemini: false,
            opencode: false,
            versions: { git: 'git version 1.2.3', gh: 'gh version 1.2.3', claude: 'claude version 1.2.3', copilot: 'copilot version 1.2.3' },
            // `claude auth status` is the one AI CLI login check so far; the rest stay null.
            logged_in: { gh: true, glab: null, ...noLogins, claude: true },
            simulated: false,
            arch: process.arch,
            tools: {},
            env_keys: [],
            env_file: '',
            git_identities: [],
            probed_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        });
        expect(h.calls.every((c) => c.verbatim === (realPlatform === 'win32'))).toBe(true);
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
        expect((await probeCapabilities(true)).logged_in).toEqual({ gh: true, glab: true, ...noLogins });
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

describe('probeCapabilities: toolchains and env (W11 Task 3)', () => {
    const emptyFile = { path: '', env: {}, keys: [], warnings: [] };

    it('reports the nine tools it finds with their version line; java and go use their own flag', async () => {
        h.present = new Set(['node', 'pnpm', 'make', 'java', 'go']);
        h.stderrOnly.add('java');
        h.custom.set('java', 'openjdk version "21.0.2" 2024-01-16\nOpenJDK Runtime');
        const caps = await probeCapabilities(true, emptyFile);
        expect(caps.tools).toEqual({
            node: 'node version 1.2.3',
            pnpm: 'pnpm version 1.2.3',
            make: 'make version 1.2.3',
            java: 'openjdk version "21.0.2" 2024-01-16',
            go: 'go version 1.2.3',
        });
        expect(h.calls.find((c) => c.bin === 'java')?.args).toEqual(['-version']);
        expect(h.calls.find((c) => c.bin === 'go')?.args).toEqual(['version']);
        expect(h.calls.find((c) => c.bin === 'node')?.args).toEqual(['--version']);
    });

    it('ATLAS_RUNNER_TOOLS adds valid names only, once each', async () => {
        process.env['ATLAS_RUNNER_TOOLS'] = 'terraform, Bad Name ,kubectl,node,';
        h.present = new Set(['terraform', 'kubectl']);
        const caps = await probeCapabilities(true, emptyFile);
        expect(caps.tools).toEqual({ terraform: 'terraform version 1.2.3', kubectl: 'kubectl version 1.2.3' });
        expect(h.calls.filter((c) => c.bin === 'node')).toHaveLength(1);
        expect(h.calls.some((c) => c.bin === 'Bad' || c.bin === 'Bad Name')).toBe(false);
    });

    it('a tool only on the env-file PATH is found; arch, env keys, env file and probe time are reported', async () => {
        h.present = new Set();
        h.onEnvPath.set('mvn', '/opt/maven/bin');
        process.env['ATLAS_RUNNER_TOOLS'] = 'mvn';
        const file = { path: '/home/u/.atlas-runner/laptop/env', env: { PATH: '/opt/maven/bin:/usr/bin', JAVA_HOME: '/opt/jdk' }, keys: ['JAVA_HOME', 'PATH'], warnings: [] };
        const caps = await probeCapabilities(true, file);
        expect(caps).toMatchObject({ arch: process.arch, tools: { mvn: 'mvn version 1.2.3' }, env_keys: ['JAVA_HOME', 'PATH'], env_file: '/home/u/.atlas-runner/laptop/env' });
        expect(Date.parse(caps.probed_at)).toBeGreaterThan(Date.now() - 60_000);
        // Without the env file the same tool is not found.
        expect((await probeCapabilities(true, emptyFile)).tools).toEqual({});
    });

    it('caps a version line at 200 characters; a tool that prints nothing counts as found with an empty line', async () => {
        h.present = new Set(['make', 'docker']);
        h.custom.set('make', 'x'.repeat(500));
        h.custom.set('docker', '');
        const caps = await probeCapabilities(true, emptyFile);
        expect(caps.tools['make']).toBe('x'.repeat(200));
        // Present with '' (not absent): dispatch reads presence with Object.hasOwn (review M4).
        expect(Object.hasOwn(caps.tools, 'docker')).toBe(true);
        expect(caps.tools['docker']).toBe('');
    });

    it('a tool that exits non-zero (the macOS java stub, F31) is not found', async () => {
        h.present = new Set(['node']);
        h.stubs.add('java');
        const caps = await probeCapabilities(true, emptyFile);
        expect(caps.tools).toEqual({ node: 'node version 1.2.3' });
        expect(h.calls.some((c) => c.bin === 'java')).toBe(true);
    });

    it('reports gemini when its binary answers --version (W10 Task 8)', async () => {
        process.env['ATLAS_GEMINI_BINARY'] = '/opt/gemini';
        h.present = new Set(['/opt/gemini']);
        const caps = await probeCapabilities(true, emptyFile);
        expect(caps.gemini).toBe(true);
        expect(caps.versions['gemini']).toBe('/opt/gemini version 1.2.3');
        expect(caps.logged_in.gemini).toBeNull();
    });

    it('reports opencode when its binary answers --version (W10 Task 14a)', async () => {
        process.env['ATLAS_OPENCODE_BINARY'] = '/opt/opencode';
        h.present = new Set(['/opt/opencode']);
        const caps = await probeCapabilities(true, emptyFile);
        expect(caps.opencode).toBe(true);
        expect(caps.versions['opencode']).toBe('/opt/opencode version 1.2.3');
        expect(caps.logged_in.opencode).toBeNull();
    });
});

describe('shellSpawn', () => {
    it('on Windows quotes arguments that cmd.exe would split or interpret', () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        expect(shellSpawn('C:/Program Files/claude.cmd', ['--version', 'sonnet&calc', 'a|b', 'C:\\my dir\\', '', 'fix it!'])).toEqual({
            file: process.env['ComSpec'] ?? 'cmd.exe',
            args: ['/d /v:off /s /c ""C:/Program Files/claude.cmd" --version "sonnet&calc" "a|b" "C:\\my dir\\\\" "" "fix it!""'],
            verbatim: true,
        });
    });

    it.each(['a"b', '%PATH%', 'a\nb', 'a\rb'])('on Windows refuses %j, which no cmd.exe quoting makes literal', (arg) => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        expect(() => shellSpawn('claude', [arg])).toThrow(/Refusing a Windows command argument/);
    });
});
