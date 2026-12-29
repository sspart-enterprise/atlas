// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type * as Fs from 'node:fs';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// renameSync can be made to fail, to drive the Windows "file held open" path on any OS.
const h = vi.hoisted(() => ({ renameError: null as NodeJS.ErrnoException | null }));
vi.mock('node:fs', async (importOriginal) => {
    const real = await importOriginal<typeof Fs>();
    return {
        ...real,
        renameSync: (a: Fs.PathLike, b: Fs.PathLike) => {
            if (h.renameError) throw h.renameError;
            real.renameSync(a, b);
        },
    };
});

const { ensureGeminiAtlasServer, geminiSessionResumable } = await import('./gemini-home.js');

const ATLAS = { url: '${ATLAS_MCP_URL}', type: 'http', headers: { Authorization: 'Bearer ${ATLAS_RUN_TOKEN}' } };
const posix = process.platform !== 'win32';
let home: string;
let file: string;
const saved = process.env['GEMINI_CLI_HOME'];

beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'atlas-gemini-home-'));
    process.env['GEMINI_CLI_HOME'] = home;
    file = join(home, '.gemini', 'settings.json');
});
afterEach(() => {
    h.renameError = null;
    if (saved === undefined) delete process.env['GEMINI_CLI_HOME'];
    else process.env['GEMINI_CLI_HOME'] = saved;
    rmSync(home, { recursive: true, force: true });
});

const read = () => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
const put = (text: string) => {
    mkdirSync(join(home, '.gemini'), { recursive: true });
    writeFileSync(file, text);
};
const noTmp = () => expect(readdirSync(join(home, '.gemini')).filter((n) => n.endsWith('.tmp'))).toEqual([]);

describe('ensureGeminiAtlasServer (W10 Gemini fix round)', () => {
    it('a) no file: creates settings.json, mode 0600, with exactly the atlas entry', () => {
        ensureGeminiAtlasServer();
        expect(read()).toEqual({ mcpServers: { atlas: ATLAS } });
        if (posix) expect(statSync(file).mode & 0o777).toBe(0o600);
        noTmp();
    });

    it('b) keeps other keys and servers, replaces an old atlas entry; e) keeps the file mode', () => {
        put(JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' }, atlas: { httpUrl: 'old' } } }));
        if (posix) chmodSync(file, 0o640);
        ensureGeminiAtlasServer();
        expect(read()).toEqual({ theme: 'dark', mcpServers: { other: { command: 'x' }, atlas: ATLAS } });
        if (posix) expect(statSync(file).mode & 0o777).toBe(0o640);
        noTmp();
    });

    it('c) a second call does not rewrite the file', () => {
        ensureGeminiAtlasServer();
        const old = new Date('2020-01-01T00:00:00Z');
        utimesSync(file, old, old);
        ensureGeminiAtlasServer();
        expect(statSync(file).mtimeMs).toBe(old.getTime());
    });

    it.each([
        ['// comments', '{\n  // mine\n  "theme": "dark"\n}'],
        ['a JSON array', '[1, 2]'],
        ['mcpServers that is not an object', '{"mcpServers": 3}'],
    ])('d) refuses %s, names the file and the entry, and leaves the bytes alone', (_name, text) => {
        put(text);
        expect(() => ensureGeminiAtlasServer()).toThrow(`${file} is not plain JSON (comments?), so Atlas will not rewrite it. Add this under "mcpServers" by hand, then retry: "atlas": ${JSON.stringify(ATLAS)}`);
        expect(readFileSync(file, 'utf8')).toBe(text);
    });

    it('f) an empty (or blank) file counts as {}', () => {
        put('  \n');
        ensureGeminiAtlasServer();
        expect(read()).toEqual({ mcpServers: { atlas: ATLAS } });
    });

    it.skipIf(!posix)('a symlinked settings.json stays a link and its target gets the entry, mode kept', () => {
        const real = join(home, 'dotfiles-settings.json');
        writeFileSync(real, '{"theme":"dark"}', { mode: 0o644 });
        chmodSync(real, 0o644);
        mkdirSync(join(home, '.gemini'));
        symlinkSync(real, file);
        ensureGeminiAtlasServer();
        expect(lstatSync(file).isSymbolicLink()).toBe(true);
        expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ theme: 'dark', mcpServers: { atlas: ATLAS } });
        expect(statSync(real).mode & 0o777).toBe(0o644);
        expect(readdirSync(home).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    });

    it.each(['EPERM', 'EACCES', 'EBUSY'])('a rename failing with %s removes the temp file and says another program may hold it', (code) => {
        put('{}');
        h.renameError = Object.assign(new Error('nope'), { code });
        expect(() => ensureGeminiAtlasServer()).toThrow(`Atlas could not update ${realpathSync(file)} (${code}: another program may have it open)`);
        expect(readFileSync(file, 'utf8')).toBe('{}');
        noTmp();
    });

    it('any other rename failure is rethrown as it is, temp file removed', () => {
        h.renameError = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        expect(() => ensureGeminiAtlasServer()).toThrow('disk full');
        noTmp();
    });
});

describe('geminiSessionResumable (W10 Gemini fix round g)', () => {
    const id = '0123abcd-0000-4000-8000-000000000001';
    const chats = () => join(home, '.gemini', 'tmp', 'proj1', 'chats');
    const chat = (name: string, lines: object[]) => {
        mkdirSync(chats(), { recursive: true });
        writeFileSync(join(chats(), name), lines.map((l) => JSON.stringify(l)).join('\n'));
    };

    it('no tmp folder: false', () => {
        expect(geminiSessionResumable(id)).toBe(false);
    });

    it('without GEMINI_CLI_HOME it looks in the OS home (read only)', () => {
        delete process.env['GEMINI_CLI_HOME'];
        expect(geminiSessionResumable(randomUUID())).toBe(false);
    });

    it('a chat file with metadata only: false; with a user record: true', () => {
        // A project folder with no chats is skipped.
        mkdirSync(join(home, '.gemini', 'tmp', 'empty-project'), { recursive: true });
        chat(`session-2026-11-12T10-00-${id.slice(0, 8)}.jsonl`, [{ sessionId: id, projectHash: 'p' }]);
        expect(geminiSessionResumable(id)).toBe(false);
        chat(`session-2026-11-12T10-00-${id.slice(0, 8)}.jsonl`, [{ sessionId: id }, { type: 'user', content: 'hi' }]);
        expect(geminiSessionResumable(id)).toBe(true);
    });

    it("another session's file, or a file that is not a session, is not this one", () => {
        chat('session-2026-11-12T10-00-ffffffff.jsonl', [{ sessionId: 'ffffffff-0000' }, { type: 'user' }]);
        chat(`notes-${id.slice(0, 8)}.jsonl`, [{ sessionId: id }, { type: 'user' }]);
        expect(geminiSessionResumable(id)).toBe(false);
    });

    it('an unreadable match is skipped', () => {
        // A directory with a matching name cannot be read as a file.
        mkdirSync(join(chats(), `session-x-${id.slice(0, 8)}.jsonl`), { recursive: true });
        expect(geminiSessionResumable(id)).toBe(false);
    });
});
