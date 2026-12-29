// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// `{{var}}` templating and `KEY=value` output parsing shared by the engine, the
// runner and the editor. Pure: no I/O, so it is safe on every side.

export const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]{0,127}$/;
export const OUTPUT_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const MAX_OUTPUT_KEYS = 64;
export const MAX_VAR_VALUE_CHARS = 4096;

const VAR_REF_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_.]{0,127})\s*\}\}/g;
const SECRET_REF_RE = /\{\{secret:([A-Za-z_][A-Za-z0-9_]*)\}\}/g;
const OUTPUT_LINE_RE = /^([A-Za-z_][A-Za-z0-9_]{0,63})=(.*)$/;

/** Replace `{{name}}` with its value; `{{secret:NAME}}` is left for the runner; unknown names become '' and are listed. */
export function renderTemplate(src: string, vars: Record<string, string>): { text: string; missing: string[] } {
    const missing: string[] = [];
    const text = src.replace(VAR_REF_RE, (_all, name: string) => {
        if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name] as string;
        if (!missing.includes(name)) missing.push(name);
        return '';
    });
    return { text, missing };
}

export function secretRefs(src: string): string[] {
    const names = new Set<string>();
    for (const m of src.matchAll(SECRET_REF_RE)) names.add(m[1] as string);
    return [...names];
}

/** `KEY=value` lines to a map: later lines win, other lines are ignored, 64 keys and 4096 chars at most. */
export function parseOutputLines(text: string): Record<string, string> {
    const out: Record<string, string> = Object.create(null) as Record<string, string>;
    let count = 0;
    for (const line of text.split(/\r?\n/)) {
        const m = OUTPUT_LINE_RE.exec(line);
        if (!m) continue;
        const key = m[1] as string;
        const known = key in out;
        if (!known && count >= MAX_OUTPUT_KEYS) continue;
        if (!known) count++;
        out[key] = (m[2] as string).slice(0, MAX_VAR_VALUE_CHARS);
    }
    return { ...out };
}
