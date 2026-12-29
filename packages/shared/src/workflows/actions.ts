// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The pure halves of the HTTP and Extract workflow steps: building the request,
// reading the response, pulling a value out of file text, and every limit and
// message both executors share. No I/O of its own (`readCappedBody` reads only
// the response it is handed, with web-standard APIs), so the server
// (api `services/workflow-actions.ts`) and the runner (`step-exec.ts`) share
// one behaviour; each does only its own fetch / file reads.

import { MAX_VAR_VALUE_CHARS, renderTemplate } from './template.js';
import type { IWorkflowHttp, IWorkflowExtract } from './index.js';

export type ActionResult = { kind: 'pass' | 'fail'; vars: Record<string, string>; summary: string } | { kind: 'unavailable'; reason: string };

/** `timeout_s` unset. */
export const DEFAULT_HTTP_TIMEOUT_S = 30;
/** The schema's bounds for `timeout_s`, applied again at run time to a graph saved before them. */
export const MIN_HTTP_TIMEOUT_S = 1;
export const MAX_HTTP_TIMEOUT_S = 300;
/** At most this much of a response body is read; past it the rest is dropped and `pick` fails. */
export const MAX_HTTP_BODY_BYTES = 1_048_576;
/** A matched file larger than this is skipped, not read. */
export const MAX_EXTRACT_FILE_BYTES = 1_048_576;
const EXTRACT_SKIPPED_DIRS = new Set(['node_modules', '.git']);
const MAX_BRACE_EXPANSIONS = 256;

const SECRET_SPLIT_RE = /(\{\{secret:[A-Za-z_][A-Za-z0-9_]*\}\})/;
const SECRET_NAME_RE = /^\{\{secret:([A-Za-z_][A-Za-z0-9_]*)\}\}$/;

export interface HttpRequestParts {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
    /** Unknown variables by name, unknown secrets as `secret:NAME`, a secret in the URL as `secret:NAME in the URL`. */
    missing: string[];
}

/** `encodeURIComponent`, with a lone surrogate (which would throw) as U+FFFD. */
function encodeUrlValue(v: string): string {
    return encodeURIComponent(v.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD'));
}

/**
 * Render vars into `src`, and secrets into the `{{secret:NAME}}` spots written in `src` itself (a var's value is never scanned for them).
 * In a URL each var value is percent-encoded, and a secret is refused: URLs end up in logs and proxies.
 */
function fill(src: string, vars: Record<string, string>, secrets: Record<string, string>, missing: string[], inUrl = false): string {
    const note = (name: string): void => {
        if (!missing.includes(name)) missing.push(name);
    };
    const values = inUrl ? Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, encodeUrlValue(v)])) : vars;
    return src
        .split(SECRET_SPLIT_RE)
        .map((part) => {
            const secret = SECRET_NAME_RE.exec(part);
            if (secret) {
                const name = secret[1] as string;
                if (inUrl) note(`secret:${name} in the URL`);
                else if (Object.prototype.hasOwnProperty.call(secrets, name)) return secrets[name] as string;
                else note(`secret:${name}`);
                return '';
            }
            const r = renderTemplate(part, values);
            r.missing.forEach(note);
            return r.text;
        })
        .join('');
}

/** A Content-Type naming JSON (`application/json`, `…+json`) or, with none, a body that opens like JSON. */
function isJsonBody(headers: Record<string, string>, body: string): boolean {
    const type = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1];
    if (type !== undefined) return /json/i.test(type);
    return /^\s*[[{]/.test(body);
}

/** Where the Owner's template sits inside a JSON string literal, after scanning `text` from state `s`. */
function scanJson(text: string, s: { inString: boolean; escaped: boolean }): void {
    for (const ch of text) {
        if (s.escaped) s.escaped = false;
        else if (s.inString && ch === '\\') s.escaped = true;
        else if (ch === '"') s.inString = !s.inString;
    }
}

const JSON_SLOT_RE = /\{\{secret:([A-Za-z_][A-Za-z0-9_]*)\}\}|\{\{\s*([A-Za-z_][A-Za-z0-9_.]{0,127})\s*\}\}/g;

/**
 * `fill` for a JSON body: a value that lands inside a string literal of the
 * Owner's template is JSON-escaped, so a `"` in an agent's output or a secret
 * can't close the string and add keys; a value outside one stays raw, so
 * `{"n": {{count}}}` still splices a number or an object in.
 */
function fillJson(src: string, vars: Record<string, string>, secrets: Record<string, string>, missing: string[]): string {
    const note = (name: string): void => {
        if (!missing.includes(name)) missing.push(name);
    };
    const state = { inString: false, escaped: false };
    let out = '';
    let last = 0;
    for (const m of src.matchAll(JSON_SLOT_RE)) {
        const literal = src.slice(last, m.index);
        scanJson(literal, state);
        out += literal;
        last = m.index + m[0].length;
        let value: string;
        if (m[1] !== undefined) {
            if (!Object.prototype.hasOwnProperty.call(secrets, m[1])) {
                note(`secret:${m[1]}`);
                continue;
            }
            value = secrets[m[1]] as string;
        } else {
            const name = m[2] as string;
            if (!Object.prototype.hasOwnProperty.call(vars, name)) {
                note(name);
                continue;
            }
            value = vars[name] as string;
        }
        out += state.inString ? JSON.stringify(value).slice(1, -1) : value;
        // A backslash just before the slot escaped nothing the Owner wrote.
        state.escaped = false;
    }
    return out + src.slice(last);
}

/** The request a step sends: vars URL-encoded into the URL; headers raw; a JSON body escapes values inside its strings, any other body is raw. */
export function buildHttpRequest(spec: IWorkflowHttp, vars: Record<string, string>, secrets: Record<string, string>): HttpRequestParts {
    const missing: string[] = [];
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(spec.headers ?? {})) headers[k] = fill(v, vars, secrets, missing);
    const url = fill(spec.url, vars, secrets, missing, true);
    const out: HttpRequestParts = { url, method: spec.method, headers, missing };
    if (spec.body !== undefined) {
        out.body = isJsonBody(spec.headers ?? {}, spec.body) ? fillJson(spec.body, vars, secrets, missing) : fill(spec.body, vars, secrets, missing);
    }
    return out;
}

/** `timeout_s` clamped to 1-300, default 30. */
export function httpTimeoutS(spec: Pick<IWorkflowHttp, 'timeout_s'>): number {
    const t = spec.timeout_s;
    if (t === undefined || !Number.isFinite(t)) return DEFAULT_HTTP_TIMEOUT_S;
    return Math.min(MAX_HTTP_TIMEOUT_S, Math.max(MIN_HTTP_TIMEOUT_S, Math.floor(t)));
}

/** The `unavailable` answer for a request whose template named values nobody has. */
export function missingValuesResult(missing: string[]): ActionResult {
    return { kind: 'unavailable', reason: `no value for ${missing.map((m) => `\`${m}\``).join(', ')}` };
}

/** A fetch that threw: only the error's kind is reported, so a URL (and a secret in it) is never echoed. */
export function httpErrorResult(err: unknown, timeoutS: number): ActionResult {
    const e = err as { name?: string; cause?: { code?: string } } | null;
    if (e?.name === 'TimeoutError') return { kind: 'unavailable', reason: `the request timed out after ${timeoutS}s` };
    if (e?.name === 'AbortError') return { kind: 'unavailable', reason: 'the step was stopped' };
    return { kind: 'unavailable', reason: `the request could not be made (${e?.cause?.code ?? e?.name ?? 'error'})` };
}

function isPlainObjectKey(key: string): boolean {
    return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

/** A dot-path (`a.b.0.c`) into parsed JSON, as text; objects are re-serialised; null and missing give null. */
function jsonPath(root: unknown, path: string): string | null {
    let cur: unknown = root;
    for (const seg of path.split('.')) {
        if (cur === null || typeof cur !== 'object' || !isPlainObjectKey(seg) || !Object.prototype.hasOwnProperty.call(cur, seg)) return null;
        cur = (cur as Record<string, unknown>)[seg];
    }
    if (cur === null || cur === undefined) return null;
    return typeof cur === 'object' ? JSON.stringify(cur) : String(cur);
}

function tryParse(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return undefined;
    }
}

export function interpretHttpResponse(spec: IWorkflowHttp, status: number, bodyText: string): { kind: 'pass' | 'fail'; vars: Record<string, string> } {
    const vars: Record<string, string> = { status: String(status), body: bodyText.slice(0, MAX_VAR_VALUE_CHARS) };
    if (spec.pick && Object.keys(spec.pick).length > 0) {
        const json = tryParse(bodyText);
        if (json !== undefined) {
            for (const [key, path] of Object.entries(spec.pick)) {
                const v = jsonPath(json, path);
                if (v !== null) vars[key] = v.slice(0, MAX_VAR_VALUE_CHARS);
            }
        }
    }
    const ok = status >= 200 && status < 300;
    return { kind: spec.route_on_status === false || ok ? 'pass' : 'fail', vars };
}

// The web-standard parts `readCappedBody` uses. Declared here because shared
// compiles with neither the DOM nor the Node lib; a fetch `Response` fits them.
interface BodyReader {
    read(): Promise<{ done: true; value?: Uint8Array | undefined } | { done: false; value: Uint8Array }>;
    cancel(): Promise<void>;
}
/** What `readCappedBody` reads: a fetch `Response`, or anything with its `body`. */
interface ResponseBody {
    body: { getReader(): BodyReader } | null;
}
declare const TextDecoder: new () => { decode(input?: Uint8Array, options?: { stream?: boolean }): string };

/**
 * A response's body as text, at most `MAX_HTTP_BODY_BYTES` of it: past that the
 * stream is cancelled, so a huge answer is never buffered whole (`truncated`).
 */
export async function readCappedBody(res: ResponseBody): Promise<{ text: string; truncated: boolean }> {
    if (!res.body) return { text: '', truncated: false };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return { text: text + decoder.decode(), truncated: false };
        const room = MAX_HTTP_BODY_BYTES - size;
        if (value.byteLength > room) {
            text += decoder.decode(value.subarray(0, room));
            try {
                await reader.cancel();
            } catch {
                // The body was cut short on purpose; a failed cancel changes nothing.
            }
            return { text, truncated: true };
        }
        text += decoder.decode(value, { stream: true });
        size += value.byteLength;
    }
}

/**
 * The step's result from the answer. A body cut at `MAX_HTTP_BODY_BYTES`
 * (`truncated`) cannot be parsed, so a step that picks from it fails and says why.
 */
export function httpResult(spec: IWorkflowHttp, status: number, body: { text: string; truncated: boolean }): ActionResult {
    const r = interpretHttpResponse(spec, status, body.truncated ? '' : body.text);
    const summary = `${spec.method} ${spec.url} returned ${status}`;
    if (body.truncated) {
        r.vars['body'] = body.text.slice(0, MAX_VAR_VALUE_CHARS);
        if (spec.pick && Object.keys(spec.pick).length > 0) {
            return { kind: 'fail', vars: r.vars, summary: `${summary}; the body is over ${MAX_HTTP_BODY_BYTES / 1_048_576} MiB, so nothing was picked from it` };
        }
    }
    return { ...r, summary };
}

/** The value the pattern selects from `content`, or null. `xml` takes a tag name, not XPath. */
export function extractValue(content: string, mode: IWorkflowExtract['mode'], pattern: string): string | null {
    let value: string | null = null;
    if (mode === 'regex') {
        try {
            const m = new RegExp(pattern).exec(content);
            value = m ? (m[1] ?? m[0]) : null;
        } catch {
            value = null;
        }
    } else if (mode === 'json') {
        const json = tryParse(content);
        value = json === undefined ? null : jsonPath(json, pattern);
    } else if (/^[A-Za-z_][\w.:-]*$/.test(pattern)) {
        const tag = pattern.replace(/[.]/g, '\\.');
        const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`).exec(content);
        value = m ? (m[1] as string).trim() : null;
    }
    return value === null ? null : value.slice(0, MAX_VAR_VALUE_CHARS);
}

/** A directory the Extract glob never walks into; `entry` is a name or a Dirent-like `{ name }`. */
export function isSkippedExtractDir(entry: unknown): boolean {
    return EXTRACT_SKIPPED_DIRS.has(typeof entry === 'string' ? entry : ((entry as { name?: string } | null)?.name ?? ''));
}

/** One matched file as the executor read it. */
export type ExtractFileRead = { content: string } | { skipped: 'too_large' | 'unreadable' };

/**
 * Pull the value from the first matching file, in sorted order. `read` does
 * the I/O (containment, size cap, decode); `aborted` stops between files.
 */
export async function extractFromFiles(
    spec: IWorkflowExtract,
    files: string[],
    read: (file: string) => Promise<ExtractFileRead>,
    aborted: () => boolean = () => false,
): Promise<ActionResult> {
    let tooLarge = 0;
    for (const f of [...files].sort()) {
        if (aborted()) return { kind: 'unavailable', reason: 'the step was stopped' };
        const got = await read(f);
        if ('skipped' in got) {
            if (got.skipped === 'too_large') tooLarge++;
            continue;
        }
        const value = extractValue(got.content, spec.mode, spec.pattern);
        if (value !== null) return { kind: 'pass', vars: { [spec.var]: value }, summary: `${spec.var} = ${value} (from ${f})` };
    }
    return { kind: 'fail', vars: {}, summary: extractFailSummary(spec, files.length, tooLarge) };
}

function files(n: number): string {
    return `${n} file${n === 1 ? '' : 's'}`;
}

/** Why no value came out: no file, every file too large, or no match in the files read. */
function extractFailSummary(spec: IWorkflowExtract, matched: number, tooLarge: number): string {
    if (matched === 0) return `no file matches ${spec.file}`;
    const skipped = `skipped ${files(tooLarge)} over ${MAX_EXTRACT_FILE_BYTES / 1_048_576} MiB`;
    if (tooLarge === matched) return skipped;
    const miss = `no ${spec.mode} match for ${spec.pattern} in ${files(matched - tooLarge)}`;
    return tooLarge > 0 ? `${miss}; ${skipped}` : miss;
}

/** True when a path `relative(root, real)` gives leaves `root`: `..` or `../…`, or an absolute path. A file named `..foo` stays inside. */
export function leavesRoot(rel: string): boolean {
    return rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:/.test(rel);
}

/**
 * Every string `{a,b}` brace expansion can give (a superset is fine: it is
 * only checked), or null past `MAX_BRACE_EXPANSIONS`. An unclosed `{` is
 * literal, and the braces after it still expand.
 */
function braceCandidates(s: string, out: string[]): boolean {
    const open = s.indexOf('{');
    if (open < 0) {
        out.push(s);
        return out.length <= MAX_BRACE_EXPANSIONS;
    }
    let depth = 0;
    let start = open + 1;
    const parts: string[] = [];
    for (let i = open; i < s.length; i++) {
        const c = s[i];
        if (c === '{') depth++;
        else if (c === ',' && depth === 1) {
            parts.push(s.slice(start, i));
            start = i + 1;
        } else if (c === '}' && --depth === 0) {
            parts.push(s.slice(start, i));
            const head = s.slice(0, open);
            const tail = s.slice(i + 1);
            return parts.every((p) => braceCandidates(head + p + tail, out));
        }
    }
    const rest: string[] = [];
    if (!braceCandidates(s.slice(open + 1), rest)) return false;
    for (const r of rest) out.push(s.slice(0, open + 1) + r);
    return out.length <= MAX_BRACE_EXPANSIONS;
}

function hasParentSegment(file: string): boolean {
    return file.split(/[\\/]/).includes('..');
}

/**
 * True for a path or glob that stays inside the repo: relative, no `..`
 * segment, no drive letter, also after brace expansion (`{..,x}`, `{.,x}.`).
 * A brace holding `..` (a range like `{a..c}` too) is refused outright.
 */
export function isSafeRepoGlob(file: string): boolean {
    if (file === '' || file.includes('\0')) return false;
    if (file.startsWith('/') || file.startsWith('\\') || /^[A-Za-z]:/.test(file)) return false;
    if (hasParentSegment(file)) return false;
    if (!file.includes('{')) return true;
    if (/\{[^{}]*\.\.[^{}]*\}/.test(file)) return false;
    const candidates: string[] = [];
    if (!braceCandidates(file, candidates)) return false;
    return candidates.every((c) => !hasParentSegment(c) && !c.startsWith('/') && !c.startsWith('\\') && !/^[A-Za-z]:/.test(c));
}
