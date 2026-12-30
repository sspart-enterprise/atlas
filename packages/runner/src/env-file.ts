// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync, statSync } from 'node:fs';

// The runner's env file (ADR 0049): `~/.atlas-runner/<name>/env`, KEY=VALUE per line,
// merged into every process the runner starts. Its values never leave this machine:
// only the key names and the path go to the server, and every value long enough to
// be told apart from ordinary text is masked in what the runner reports.

export interface IEnvFile {
    path: string;
    env: Record<string, string>;
    keys: string[];
    warnings: string[];
}

export const ENV_FILE_HEADER = [
    '# Environment for every job this runner starts: KEY=VALUE, one per line.',
    '# Values stay on this machine. Atlas receives only the key names.',
    '# Values are literal: no $VAR expansion (use absolute paths), no comment after a value.',
    '# JAVA_HOME=/usr/lib/jvm/temurin-21',
    '# HTTPS_PROXY=http://proxy.example.com:3128',
    '',
].join('\n');

export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A value of this length or more is masked whatever its key. */
const MASK_MIN = 8;
/** A shorter value is still masked from this length when its key names a secret (F12). */
const SECRET_KEY_MASK_MIN = 4;
// Whole underscore-separated segments only, so PATH, CLASSPATH, NODE_PATH, BYPASS or KEYBOARD never match (review M7).
const SECRET_KEY_RE = /(?:^|_)(?:TOKENS?|SECRETS?|PASS|PASSWORD|PASSWD|PASSPHRASE|KEYS?|APIKEY|AUTH|CREDS?|CREDENTIALS?|PIN|PWD|PAT)(?:_|$)/i;

/**
 * Values are literal: no `$VAR` expansion (a PATH entry must be absolute) and no inline `# comment`.
 * A UTF-8 BOM (Windows Notepad) is dropped.
 */
function parseEnvFile(text: string): { env: Record<string, string>; warnings: string[] } {
    const env: Record<string, string> = {};
    const warnings: string[] = [];
    text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, i) => {
        const line = raw.trim();
        if (!line || line.startsWith('#')) return;
        const body = line.startsWith('export ') ? line.slice(7).trimStart() : line;
        const eq = body.indexOf('=');
        if (eq === -1) {
            warnings.push(`env file line ${i + 1} ignored: no "="`);
            return;
        }
        const key = body.slice(0, eq).trim();
        if (!ENV_KEY_RE.test(key)) {
            warnings.push(`env file line ${i + 1} ignored: "${key}" is not a valid name`);
            return;
        }
        let value = body.slice(eq + 1).trim();
        if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1);
        env[key] = value;
    });
    return { env, warnings };
}

function masked(key: string, value: string): boolean {
    return value.length >= MASK_MIN || (value.length >= SECRET_KEY_MASK_MIN && SECRET_KEY_RE.test(key));
}

/** A missing file is empty. On POSIX a file others can read refuses (the runner will not start on it). */
export function readEnvFile(path: string): IEnvFile {
    if (!existsSync(path)) return { path, env: {}, keys: [], warnings: [] };
    if (process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) {
        throw new Error(`${path} is readable by other users. Run: chmod 600 ${path}`);
    }
    const { env, warnings } = parseEnvFile(readFileSync(path, 'utf8'));
    for (const [k, v] of Object.entries(env)) if (v && !masked(k, v)) warnings.push(`env file: ${k} is short and will not be masked`);
    return { path, env, keys: Object.keys(env).sort(), warnings };
}

let current: IEnvFile = { path: '', env: {}, keys: [], warnings: [] };
// Add-only for the life of the process: a job started before a Re-check still holds the old
// values in its env, so a removed or rotated value must stay masked (review I1).
const forms = new Set<string>();
/** Every form a masked value can take in output, longest first. */
let maskForms: string[] = [];
let longestForm = 0;

export function setEnvFile(f: IEnvFile): void {
    current = f;
    for (const [k, v] of Object.entries(f.env)) {
        if (masked(k, v)) addForms(v);
    }
    sortForms();
}

function addForms(v: string): void {
    // Agent lines are stream-json and transcripts JSONL, so a value with `\` or `"` shows escaped;
    // a proxy URL with credentials can show percent-encoded (F10).
    forms.add(v);
    forms.add(JSON.stringify(v).slice(1, -1));
    forms.add(encodeURIComponent(v));
}

function sortForms(): void {
    maskForms = [...forms].sort((a, b) => b.length - a.length);
    longestForm = maskForms[0]?.length ?? 0;
}

/** Masks a secret that is not in the env file (a git identity's token) in everything the runner reports. */
export function maskSecret(value: string): void {
    addForms(value);
    sortForms();
}

/** The git identity of the job being run (`git-identity.ts`); every spawn inside the job gets it. */
const jobIdentity = new AsyncLocalStorage<Record<string, string>>();

export function withIdentityEnv<T>(env: Record<string, string>, fn: () => T): T {
    return jobIdentity.run(env, fn);
}

export function envFile(): IEnvFile {
    return current;
}

/** Precedence, lowest first: `base` (the runner's own env, or command.run's allowlist), the env file, the job's git identity, Atlas's own variables. */
export function withJobEnv(base: NodeJS.ProcessEnv, atlas: Record<string, string> = {}): NodeJS.ProcessEnv {
    return { ...base, ...current.env, ...jobIdentity.getStore(), ...atlas };
}

/** The longest masked form: a stream cut mid-line keeps this minus one characters back (F11). */
export function longestMaskedValue(): number {
    return longestForm;
}

function maskRaw(text: string): string {
    let out = text;
    for (const v of maskForms) if (out.includes(v)) out = out.split(v).join('***');
    return out;
}

// A JSON string token in raw text. On a line that parses as JSON, quotes outside strings never occur.
const JSON_STRING_RE = /"(?:[^"\\]|\\.)*"/g;

/** One string token, masked in place; re-encoded only if the in-place cut would break its escapes. */
function maskToken(tok: string): string {
    const inner = tok.slice(1, -1);
    const m = maskRaw(inner);
    if (m === inner) return tok;
    try {
        JSON.parse(`"${m}"`);
        return `"${m}"`;
    } catch {
        return JSON.stringify(maskRaw(JSON.parse(tok) as string));
    }
}

/**
 * One line: a JSON line (stream-json, JSONL transcripts, which the server parses) is masked inside
 * its string tokens only, in the raw text, so the line stays byte-for-byte the same apart from the
 * masked substrings: whitespace, number spelling and `false`/`null` are never touched (review M1).
 * ponytail: a value printed as a bare JSON number or literal stays visible; ADR 0049 records it.
 */
function maskLine(line: string): string {
    if (!maskForms.some((v) => line.includes(v))) return line;
    const t = line.trimStart();
    if (t.startsWith('{') || t.startsWith('[')) {
        try {
            JSON.parse(line);
            return line.replace(JSON_STRING_RE, maskToken);
        } catch {
            /* not JSON: masked as text */
        }
    }
    return maskRaw(line);
}

export function maskEnvText(text: string): string {
    if (!maskForms.length) return text;
    return text.includes('\n') ? text.split('\n').map(maskLine).join('\n') : maskLine(text);
}

/**
 * Every string in `value`, deeply, with env-file values as `***`.
 * ponytail: every value of 8+ chars is masked, paths included (`JAVA_HOME` turns a path in a log
 * into `***`); a per-key opt-out in the env file is the upgrade if that hides too much.
 */
export function maskEnvValues<T>(value: T): T {
    if (!maskForms.length) return value;
    if (typeof value === 'string') return maskEnvText(value) as T;
    if (Array.isArray(value)) return value.map((v: unknown) => maskEnvValues(v)) as T;
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskEnvValues(v)])) as T;
    }
    return value;
}

// ponytail: the text keys of a job result (F9). Structural keys (a worktree path, base_sha, cwd,
// branch, PR URL) are read back by the server, so masking them would break runs; a value equal
// to one of those is sent as is there. A new result type adds its text keys here.
const RESULT_TEXT_KEYS = new Set(['output', 'reason', 'transcript', 'stdout', 'stderr', 'diff', 'collect_error', 'message', 'text', 'summary', 'vars', 'outputs']);

/** A job result with env-file values masked in its text fields only, at any depth. */
export function maskJobResult<T>(value: T): T {
    if (!maskForms.length) return value;
    if (Array.isArray(value)) return value.map((v: unknown) => maskJobResult(v)) as T;
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, RESULT_TEXT_KEYS.has(k) ? maskEnvValues(v) : maskJobResult(v)])) as T;
    }
    return value;
}

const MAX_LINE = 64 * 1024;

/**
 * Splits a child's stream into lines (decode it with `setEncoding('utf8')` first, so a character is
 * never cut in two). A line past 64 KB is flushed early after `mask`, keeping its last `keep` chars
 * back, so a secret cut at the flush point is still whole in the next piece (F11).
 */
export function lineBuffer(onLine: (line: string) => void, mask: (s: string) => string, keep: () => number, maxLine = MAX_LINE): { push: (chunk: string) => void; end: () => void } {
    let buf = '';
    return {
        push(chunk) {
            buf += chunk;
            for (let i = buf.indexOf('\n'); i !== -1; i = buf.indexOf('\n')) {
                onLine(buf.slice(0, i).replace(/\r$/, ''));
                buf = buf.slice(i + 1);
            }
            if (buf.length > maxLine) {
                const m = mask(buf);
                const k = Math.max(0, keep() - 1);
                onLine(m.slice(0, m.length - k));
                buf = m.slice(m.length - k);
            }
        },
        end() {
            if (buf) onLine(buf);
            buf = '';
        },
    };
}
