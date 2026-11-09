import type * as ChildProcess from 'node:child_process';
import type * as FsPromises from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// The file browser itself (explorer.exe / open / xdg-open) is faked: a test must not pop a window.
const h = vi.hoisted(() => ({ calls: [] as Array<{ bin: string; args: string[] }>, fail: false }));
vi.mock('node:child_process', async (importOriginal) => {
    const real = await importOriginal<typeof ChildProcess>();
    return {
        ...real,
        spawn: (bin: string, args: string[]) => {
            h.calls.push({ bin, args });
            const child = Object.assign(new EventEmitter(), { unref: () => undefined });
            setImmediate(() => (h.fail ? child.emit('error', new Error(`spawn ${bin} ENOENT`)) : child.emit('spawn')));
            return child;
        },
        // `gh` too: promisify of a plain callback function resolves the second argument.
        execFile: (bin: string, args: string[], _opts: unknown, cb: (err: Error | null, out: { stdout: string; stderr: string }) => void) => {
            h.calls.push({ bin, args });
            cb(null, { stdout: '{"state":"MERGED"}', stderr: '' });
        },
    };
});

// Off Windows no `C:\` exists; let it, so the drive list has something to show.
vi.mock('node:fs/promises', async (importOriginal) => {
    const real = await importOriginal<typeof FsPromises>();
    return { ...real, access: (p: string) => (p === 'C:\\' ? Promise.resolve() : real.access(p)) };
});

const { localRpc, systemOpener } = await import('./local-rpc.js');

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-rpc-'));
const realPlatform = process.platform;
afterEach(() => Object.defineProperty(process, 'platform', { value: realPlatform }));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const noOpen = async () => 'none';

describe('local.rpc folder picker', () => {
    it('lists drives on Windows and / elsewhere, refuses files, and stops at the root', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        const drives = await localRpc(root, { op: 'fs.list', path: ' ' }, noOpen);
        expect(drives).toMatchObject({ path: '', parent: null });
        expect('entries' in drives && drives.entries.some((e) => e.name === 'C:\\')).toBe(true);
        if (realPlatform === 'win32') expect('entries' in drives && drives.entries.some((e) => e.name === parse(root).root)).toBe(true);

        Object.defineProperty(process, 'platform', { value: 'linux' });
        const slash = await localRpc(root, { op: 'fs.list', path: 'DRIVES' }, noOpen);
        expect(slash).toMatchObject({ path: '/', parent: null });

        writeFileSync(join(root, 'file.txt'), 'x');
        await expect(localRpc(root, { op: 'fs.list', path: join(root, 'file.txt') }, noOpen)).rejects.toThrow('Path is not a directory');
        const top = parse(root).root;
        expect(await localRpc(root, { op: 'fs.list', path: top }, noOpen)).toMatchObject({ path: top, parent: null });
        mkdirSync(join(root, 'B'), { recursive: true });
        mkdirSync(join(root, 'a'), { recursive: true });
        const list = await localRpc(root, { op: 'fs.list', path: root }, noOpen);
        expect('entries' in list && list.entries.map((e) => e.name)).toEqual(['a', 'B']);
    });

    it('stats a missing path and joins onto a drive root', async () => {
        expect(await localRpc(root, { op: 'fs.stat', path: join(root, 'nope') }, noOpen)).toMatchObject({ exists: false, is_directory: false });
        expect(await localRpc(root, { op: 'fs.stat', path: root }, noOpen)).toMatchObject({ exists: true, is_directory: true });
        expect(await localRpc(root, { op: 'fs.join', base: 'D:\\', name: 'src' }, noOpen)).toEqual({ path: 'D:\\src' });
    });
});

describe('local.rpc gh.prView', () => {
    it('runs gh pr view with the asked fields and returns its JSON; refuses anything but a URL', async () => {
        const url = 'https://github.com/foo/bar/pull/1';
        expect(await localRpc(root, { op: 'gh.prView', url, fields: ['state', 'headRefOid'] }, noOpen)).toEqual({ json: '{"state":"MERGED"}' });
        expect(h.calls.at(-1)).toEqual({ bin: 'gh', args: ['pr', 'view', url, '--json', 'state,headRefOid'] });
        await expect(localRpc(root, { op: 'gh.prView', url: '--web', fields: ['state'] }, noOpen)).rejects.toThrow('Not a pull request URL');
    });
});

describe('system opener', () => {
    it('opens the platform file browser, and rejects when it is missing', async () => {
        for (const [platform, bin, name] of [
            ['win32', 'explorer.exe', 'File Explorer'],
            ['darwin', 'open', 'Finder'],
            ['linux', 'xdg-open', 'file manager'],
        ] as const) {
            Object.defineProperty(process, 'platform', { value: platform });
            expect(await systemOpener(root)).toBe(name);
            expect(h.calls.at(-1)).toEqual({ bin, args: [root] });
        }
        h.fail = true;
        await expect(systemOpener(root)).rejects.toThrow('ENOENT');
        h.fail = false;
    });
});
