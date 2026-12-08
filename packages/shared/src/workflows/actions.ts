// The pure halves of the HTTP and Extract workflow steps: building the request,
// reading the response, and pulling a value out of file text. No I/O, so the
// server and the runner share one behaviour; each does only its own fetch / read.

import { MAX_VAR_VALUE_CHARS, renderTemplate } from './template.js';
import type { IWorkflowHttp, IWorkflowExtract } from './index.js';

export type ActionResult = { kind: 'pass' | 'fail'; vars: Record<string, string>; summary: string } | { kind: 'unavailable'; reason: string };

const SECRET_SPLIT_RE = /(\{\{secret:[A-Za-z_][A-Za-z0-9_]*\}\})/;
const SECRET_NAME_RE = /^\{\{secret:([A-Za-z_][A-Za-z0-9_]*)\}\}$/;

export interface HttpRequestParts {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
    /** Unknown variables by name, unknown secrets as `secret:NAME`. */
    missing: string[];
}

/** Render vars into `src`, and secrets into the `{{secret:NAME}}` spots written in `src` itself (a var's value is never scanned for them). */
function fill(src: string, vars: Record<string, string>, secrets: Record<string, string>, missing: string[]): string {
    const note = (name: string): void => {
        if (!missing.includes(name)) missing.push(name);
    };
    return src
        .split(SECRET_SPLIT_RE)
        .map((part) => {
            const secret = SECRET_NAME_RE.exec(part);
            if (secret) {
                const name = secret[1] as string;
                if (Object.prototype.hasOwnProperty.call(secrets, name)) return secrets[name] as string;
                note(`secret:${name}`);
                return '';
            }
            const r = renderTemplate(part, vars);
            r.missing.forEach(note);
            return r.text;
        })
        .join('');
}

export function buildHttpRequest(spec: IWorkflowHttp, vars: Record<string, string>, secrets: Record<string, string>): HttpRequestParts {
    const missing: string[] = [];
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(spec.headers ?? {})) headers[k] = fill(v, vars, secrets, missing);
    const url = fill(spec.url, vars, secrets, missing);
    const out: HttpRequestParts = { url, method: spec.method, headers, missing };
    if (spec.body !== undefined) out.body = fill(spec.body, vars, secrets, missing);
    return out;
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

/** True for a path or glob that stays inside the repo: relative, no `..` segment, no drive letter. */
export function isSafeRepoGlob(file: string): boolean {
    if (file === '' || file.includes('\0')) return false;
    if (file.startsWith('/') || file.startsWith('\\') || /^[A-Za-z]:/.test(file)) return false;
    return !file.split(/[\\/]/).includes('..');
}
