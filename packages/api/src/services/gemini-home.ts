// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// What Atlas keeps in the Gemini CLI's own home (ADR 0047 decisions 14, 18), for the
// in-process executor and terminals. Twin of packages/runner/src/gemini-home.ts: the
// API cannot import the runner at run time, so keep the two identical.

/** Gemini CLI 0.68.0's own rule (`homedir()` in its Storage): GEMINI_CLI_HOME, else the OS home. */
function geminiDir(): string {
    return join(process.env['GEMINI_CLI_HOME'] || homedir(), '.gemini');
}

// Literal `${…}`: Gemini expands them from the child's env when it loads its
// settings (its MCP transport would not: it redacts *TOKEN* vars), so the
// token is never on disk. Outside an Atlas run neither var is set and the
// entry is inert: Gemini warns that `atlas` cannot connect and carries on.
// `url` + `type: http` is 0.68.0's streamable-HTTP form (`httpUrl` is deprecated).
const ATLAS_SERVER = { url: '${ATLAS_MCP_URL}', type: 'http', headers: { Authorization: 'Bearer ${ATLAS_RUN_TOKEN}' } };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Upserts the `atlas` MCP server into ~/.gemini/settings.json, keeping every
 * other key, before a Gemini run or terminal. A file that is not plain JSON
 * (Gemini accepts comments) is never rewritten: the run fails and names the
 * entry to add by hand.
 */
export function ensureGeminiAtlasServer(): void {
    const file = join(geminiDir(), 'settings.json');
    const existed = existsSync(file);
    const text = existed ? readFileSync(file, 'utf8') : '';
    let cfg: unknown = {};
    if (text.trim()) {
        try {
            cfg = JSON.parse(text);
        } catch {
            cfg = null;
        }
    }
    if (!isObj(cfg) || (cfg['mcpServers'] !== undefined && !isObj(cfg['mcpServers']))) {
        throw new Error(
            `${file} is not plain JSON (comments?), so Atlas will not rewrite it. Add this under "mcpServers" by hand, then retry: "atlas": ${JSON.stringify(ATLAS_SERVER)}`,
        );
    }
    const servers = isObj(cfg['mcpServers']) ? cfg['mcpServers'] : {};
    if (JSON.stringify(servers['atlas']) === JSON.stringify(ATLAS_SERVER)) return;
    mkdirSync(dirname(file), { recursive: true });
    // Through a symlink (dotfiles repos): write the real file, so the link stays a link.
    const target = existed ? realpathSync(file) : file;
    // Temp file + rename, so a concurrent Gemini start never reads half a file.
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ ...cfg, mcpServers: { ...servers, atlas: ATLAS_SERVER } }, null, 2)}\n`, {
        encoding: 'utf8',
        mode: existed ? statSync(target).mode & 0o777 : 0o600,
    });
    try {
        renameSync(tmp, target);
    } catch (err) {
        rmSync(tmp, { force: true });
        const code = (err as NodeJS.ErrnoException).code;
        // Windows refuses to replace a file another process holds open (an editor, a running Gemini).
        if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
            throw new Error(
                `Atlas could not update ${target} (${code}: another program may have it open). Close it and retry, or add this under "mcpServers" by hand: "atlas": ${JSON.stringify(ATLAS_SERVER)}`,
            );
        }
        throw err;
    }
}

/**
 * Whether `--resume <id>` can find this session. Gemini lists only sessions
 * with a real message, so a terminal stopped before its first prompt would
 * exit 42 on Resume; the caller starts it fresh with the same id instead.
 * ponytail: a user/gemini record anywhere in the chat file stands in for
 * Gemini's `hasResumableContent`; pilot P11 checks the two agree.
 */
export function geminiSessionResumable(sessionId: string): boolean {
    const tmp = join(geminiDir(), 'tmp');
    const suffix = `-${sessionId.slice(0, 8)}.jsonl`;
    let projects: string[];
    try {
        projects = readdirSync(tmp);
    } catch {
        return false;
    }
    for (const project of projects) {
        const chats = join(tmp, project, 'chats');
        let names: string[];
        try {
            names = readdirSync(chats);
        } catch {
            continue;
        }
        for (const name of names) {
            if (!name.startsWith('session-') || !name.endsWith(suffix)) continue;
            try {
                const text = readFileSync(join(chats, name), 'utf8');
                if (text.includes(sessionId) && /"type"\s*:\s*"(user|gemini)"/.test(text)) return true;
            } catch {
                /* unreadable: keep looking */
            }
        }
    }
    return false;
}
