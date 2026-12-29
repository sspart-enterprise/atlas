// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureGeminiAtlasServer, geminiSessionResumable } from './gemini-home.js';

// A rename can be made to fail (Windows EPERM when another program holds the file).
const renameFails = vi.hoisted(() => ({ code: null as string | null }));
vi.mock('node:fs', async (orig) => {
    const real = await orig<typeof NodeFs>();
    return {
        ...real,
        renameSync: (a: string, b: string) => {
            if (renameFails.code) throw Object.assign(new Error(`rename ${renameFails.code}`), { code: renameFails.code });
            return real.renameSync(a, b);
        },
    };
});

// The API twin of packages/runner/src/gemini-home.ts (Gemini fix round C1, ADR 0047).
const ATLAS = { url: '${ATLAS_MCP_URL}', type: 'http', headers: { Authorization: 'Bearer ${ATLAS_RUN_TOKEN}' } };
const POSIX = process.platform !== 'win32';
let home: string;
const settings = () => join(home, '.gemini', 'settings.json');
const write = (text: string) => {
    mkdirSync(join(home, '.gemini'), { recursive: true });
    writeFileSync(settings(), text);
};
const read = () => JSON.parse(readFileSync(settings(), 'utf8')) as Record<string, unknown>;

beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'atlas-gemini-home-'));
    vi.stubEnv('GEMINI_CLI_HOME', home);
});
afterEach(() => {
    renameFails.code = null;
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
});

describe('ensureGeminiAtlasServer', () => {
    it('a) creates .gemini/settings.json (0600) holding exactly the atlas server, token as a literal placeholder', () => {
        ensureGeminiAtlasServer();
        expect(read()).toEqual({ mcpServers: { atlas: ATLAS } });
        if (POSIX) expect(statSync(settings()).mode & 0o777).toBe(0o600);
        expect(readdirSync(join(home, '.gemini')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    });

    it('b) keeps other keys and servers and replaces an old atlas entry; e) keeps the file mode', () => {
        write(JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' }, atlas: { httpUrl: 'old' } } }));
        if (POSIX) chmodSync(settings(), 0o644);
        ensureGeminiAtlasServer();
        expect(read()).toEqual({ theme: 'dark', mcpServers: { other: { command: 'x' }, atlas: ATLAS } });
        if (POSIX) expect(statSync(settings()).mode & 0o777).toBe(0o644);
    });

    it('c) a second call changes nothing (idempotent)', () => {
        ensureGeminiAtlasServer();
        const before = statSync(settings()).mtimeMs;
        const bytes = readFileSync(settings(), 'utf8');
        ensureGeminiAtlasServer();
        expect(statSync(settings()).mtimeMs).toBe(before);
        expect(readFileSync(settings(), 'utf8')).toBe(bytes);
    });

    it('d) comments, an array, or a non-object mcpServers throw naming the file and the entry, leaving the bytes', () => {
        for (const text of ['{ // mine\n "theme": "dark" }', '[1, 2]', '{"mcpServers": 3}']) {
            write(text);
            expect(() => ensureGeminiAtlasServer()).toThrow(new RegExp(`${settings().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} is not plain JSON.*"atlas": \\{"url":"\\$\\{ATLAS_MCP_URL\\}"`));
            expect(readFileSync(settings(), 'utf8')).toBe(text);
        }
    });

    it('f) an empty file reads as {}', () => {
        write('  \n');
        ensureGeminiAtlasServer();
        expect(read()).toEqual({ mcpServers: { atlas: ATLAS } });
    });

    it.runIf(POSIX)('writes through a symlinked settings.json, which stays a link', () => {
        const real = join(home, 'dotfiles-settings.json');
        writeFileSync(real, '{"theme":"light"}');
        mkdirSync(join(home, '.gemini'));
        symlinkSync(real, settings());
        ensureGeminiAtlasServer();
        expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ theme: 'light', mcpServers: { atlas: ATLAS } });
        expect(readdirSync(join(home, '.gemini'))).toEqual(['settings.json']);
    });
});

describe('a failed rename', () => {
    it('EPERM/EACCES/EBUSY say another program may have it open; anything else is rethrown; no temp file is left', () => {
        for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
            renameFails.code = code;
            expect(() => ensureGeminiAtlasServer()).toThrow(new RegExp(`could not update .*settings\\.json \\(${code}: another program may have it open\\)`));
        }
        renameFails.code = 'EXDEV';
        expect(() => ensureGeminiAtlasServer()).toThrow('rename EXDEV');
        expect(readdirSync(join(home, '.gemini'))).toEqual([]);
    });
});

describe('geminiSessionResumable', () => {
    const ID = 'abcdef12-0000-0000-0000-000000000000';
    const chat = (project: string, name: string, text: string) => {
        mkdirSync(join(home, '.gemini', 'tmp', project, 'chats'), { recursive: true });
        writeFileSync(join(home, '.gemini', 'tmp', project, 'chats', name), text);
    };

    it('g) no tmp dir, metadata only, or another id is false; a user record is true', () => {
        expect(geminiSessionResumable(ID)).toBe(false);
        mkdirSync(join(home, '.gemini', 'tmp', 'no-chats-dir'), { recursive: true });
        chat('p1', `session-2026-abcdef12.jsonl`, `{"sessionId":"${ID}","kind":"meta"}\n`);
        chat('p1', 'notes.txt', ID);
        expect(geminiSessionResumable(ID)).toBe(false);
        chat('p2', `session-2026-99999999.jsonl`, `{"sessionId":"99999999","type":"user"}\n`);
        expect(geminiSessionResumable(ID)).toBe(false);
        chat('p3', `session-2026-abcdef12.jsonl`, `{"sessionId":"${ID}"}\n{"type": "user","text":"hi"}\n`);
        expect(geminiSessionResumable(ID)).toBe(true);
    });

    it('a gemini record counts; an unreadable match is skipped', () => {
        chat('p1', `session-a-abcdef12.jsonl`, `{"sessionId":"${ID}","type":"gemini"}`);
        expect(geminiSessionResumable(ID)).toBe(true);
        rmSync(join(home, '.gemini', 'tmp'), { recursive: true });
        mkdirSync(join(home, '.gemini', 'tmp', 'p', 'chats', `session-dir-abcdef12.jsonl`), { recursive: true });
        expect(geminiSessionResumable(ID)).toBe(false);
    });

    it('falls back to the OS home when GEMINI_CLI_HOME is unset', () => {
        vi.stubEnv('GEMINI_CLI_HOME', '');
        expect(geminiSessionResumable('zzzzzzzz-not-a-real-session')).toBe(false);
    });
});

describe('twin guard', () => {
    it('is identical to the runner copy below the header comment', () => {
        const body = (p: string) => {
            const t = readFileSync(new URL(p, import.meta.url), 'utf8');
            return t.slice(t.indexOf("/** Gemini CLI 0.68.0's own rule"));
        };
        expect(body('./gemini-home.ts')).toBe(body('../../../runner/src/gemini-home.ts'));
    });
});
