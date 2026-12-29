// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { parseOutputLines } from '@atlas/shared';
import type { IRunOutcome, IRunOutcomeChecklistItem, RunOutcomeKind } from '@atlas/shared';

// Task 12 — fenced-block parser. Every agent ends its CLI output with a
// `atlas-outcome` block; the runner scans the captured output_text on
// completion and turns it into a structured `IRunOutcome` for routing.
//
// Format the agent must emit:
//
//   ```atlas-outcome
//   outcome: done | rejected | asked_question
//   summary: |
//     What I did this round.
//     Multi-line OK after the | pipe.
//   reason: |
//     (only when outcome is 'rejected' or 'asked_question')
//   checklist:
//     - id: 1
//       passed: true
//     - id: 2
//       passed: false
//       evidence: "no tests yet"
//   ```
//
// Hand-rolled parser (avoids a yaml dependency for a four-field block).
// Returns null when the block is missing or unparseable; the runner
// treats that as `'asked_question'` so a silent agent never advances
// the chain.

const VALID_OUTCOMES: ReadonlyArray<RunOutcomeKind> = ['done', 'rejected', 'asked_question'];
const FENCE_RE = /```atlas-outcome\s*\n([\s\S]*?)\n```/g;
// Fallback: models sometimes label the block ```yaml (or leave it bare) on a
// resumed run. Accept it only when the body opens with `outcome:`.
const LOOSE_FENCE_RE = /```(?:ya?ml)?[ \t]*\n(outcome:[\s\S]*?)\n```/g;

// Claude CLI runs under `--output-format=stream-json`: every event is a JSON
// object on its own line, and the agent's text lives inside JSON-escaped
// strings (`\n` is the two-character escape, not 0x0A). Regex-scanning the
// raw NDJSON would never match the fence. Mirror `parseClaudeCostFromOutput`
// (agent-runner.ts) and lift the final `type:result` line — JSON.parse turns
// `\n` back into real newlines so the existing fence regex matches.
//
// Copilot CLI emits plain text to stdout, so the fallback path (return null,
// scan raw output verbatim) keeps Copilot agents and the plaintext unit-test
// fixtures working unchanged.
export function extractClaudeResultText(outputText: string): string | null {
    const lines = outputText.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
        // reason: `i` is always within [0, lines.length) here, so
        // `lines[i]` is never undefined — the `?? ''` fallback exists only
        // to satisfy noUncheckedIndexedAccess and is unreachable at runtime.
        /* v8 ignore next */
        const line = (lines[i] ?? '').trim();
        if (!line.startsWith('{')) continue;
        try {
            const obj = JSON.parse(line) as Record<string, unknown>;
            if (obj['type'] !== 'result') continue;
            const result = obj['result'];
            if (typeof result === 'string' && result.length > 0) return result;
        } catch {
            /* keep searching */
        }
    }
    return null;
}

/** Locate the LAST `atlas-outcome` block in the output; multiple is unusual but the last wins. */
function extractBlockBody(outputText: string): string | null {
    const last = (re: RegExp) => [...outputText.matchAll(re)].at(-1)?.[1] || null;
    return last(FENCE_RE) ?? last(LOOSE_FENCE_RE);
}

interface ParsedField {
    key: string;
    value: string;
    indent: number;
}

/** Split a block body into top-level fields. Handles single-line and `|` block-scalar values. */
function splitFields(body: string): ParsedField[] {
    const lines = body.split('\n');
    const fields: ParsedField[] = [];
    let i = 0;
    while (i < lines.length) {
        // reason: `i` is always within [0, lines.length) here — the `?? ''`
        // fallback exists only to satisfy noUncheckedIndexedAccess.
        /* v8 ignore next */
        const line = lines[i] ?? '';
        const m = /^(\s*)([a-z_]+):\s*(.*)$/.exec(line);
        if (!m) {
            i += 1;
            continue;
        }
        const indent = m[1]!.length;
        const key = m[2]!;
        // reason: group 3 is `(.*)$` — it always matches (possibly empty
        // string) whenever `m` is non-null, so `m[3]` is never undefined.
        /* v8 ignore next */
        const rest = m[3] ?? '';
        if (indent !== 0) {
            // Nested under a previous field — handled by the field's own parser.
            i += 1;
            continue;
        }
        if (rest === '|') {
            // Block scalar; consume indented continuation lines.
            const chunks: string[] = [];
            i += 1;
            while (i < lines.length) {
                // reason: `i` is always within [0, lines.length) here — the
                // `?? ''` fallback exists only to satisfy noUncheckedIndexedAccess.
                /* v8 ignore next */
                const next = lines[i] ?? '';
                if (/^\S/.test(next) && next.length > 0) break;
                chunks.push(next.replace(/^ {2,4}/, ''));
                i += 1;
            }
            fields.push({ key, value: chunks.join('\n').trim(), indent });
        } else if (rest === '') {
            // Container (e.g. `checklist:`); slurp indented child lines.
            const chunks: string[] = [];
            i += 1;
            while (i < lines.length) {
                // reason: `i` is always within [0, lines.length) here — the
                // `?? ''` fallback exists only to satisfy noUncheckedIndexedAccess.
                /* v8 ignore next */
                const next = lines[i] ?? '';
                if (/^\S/.test(next) && next.length > 0) break;
                chunks.push(next);
                i += 1;
            }
            fields.push({ key, value: chunks.join('\n'), indent });
        } else {
            fields.push({ key, value: rest.trim(), indent });
            i += 1;
        }
    }
    return fields;
}

/** `outputs:` children (`  key: value`) to a map; key and size limits are `parseOutputLines`'s. */
function parseOutputsBlock(raw: string): Record<string, string> {
    const lines: string[] = [];
    for (const line of raw.split('\n')) {
        const kv = /^\s+([^\s:]+):\s*(.*)$/.exec(line);
        if (kv) lines.push(`${kv[1]}=${unquote(kv[2] ?? '')}`);
    }
    return parseOutputLines(lines.join('\n'));
}

function unquote(s: string): string {
    const t = s.trim();
    if (
        (t.startsWith('"') && t.endsWith('"')) ||
        (t.startsWith("'") && t.endsWith("'"))
    ) {
        return t.slice(1, -1);
    }
    return t;
}

function parseChecklist(raw: string): IRunOutcomeChecklistItem[] {
    const items: IRunOutcomeChecklistItem[] = [];
    const lines = raw.split('\n');
    let current: Partial<IRunOutcomeChecklistItem> | null = null;
    for (const rawLine of lines) {
        const line = rawLine.replace(/\s+$/, '');
        if (line.length === 0) continue;
        const start = /^\s*-\s+(.+)$/.exec(line);
        if (start) {
            if (current && typeof current.id === 'number' && typeof current.passed === 'boolean') {
                items.push(current as IRunOutcomeChecklistItem);
            }
            current = {};
            // reason: group 1 is `(.+)$` — it only matches when `start` is
            // non-null, so `start[1]` is never undefined here.
            /* v8 ignore next */
            const rest = start[1] ?? '';
            const kv = /^([a-z_]+):\s*(.*)$/.exec(rest);
            // reason: group 2 is `(.*)$` — it always matches (possibly
            // empty) whenever `kv` is non-null, so `kv[2]` is never undefined.
            /* v8 ignore next */
            if (kv) applyKv(current, kv[1]!, kv[2] ?? '');
            continue;
        }
        const kv = /^\s+([a-z_]+):\s*(.*)$/.exec(line);
        // reason: group 2 is `(.*)$` — it always matches (possibly empty)
        // whenever `kv` is non-null, so `kv[2]` is never undefined.
        /* v8 ignore next */
        if (kv && current) applyKv(current, kv[1]!, kv[2] ?? '');
    }
    if (current && typeof current.id === 'number' && typeof current.passed === 'boolean') {
        items.push(current as IRunOutcomeChecklistItem);
    }
    return items;
}

function applyKv(target: Partial<IRunOutcomeChecklistItem>, key: string, raw: string): void {
    const v = unquote(raw);
    if (key === 'id') {
        const n = Number(v);
        if (Number.isFinite(n) && Number.isInteger(n)) target.id = n;
    } else if (key === 'passed') {
        if (v === 'true') target.passed = true;
        else if (v === 'false') target.passed = false;
    } else if (key === 'evidence') {
        target.evidence = v;
    }
}

/**
 * Parse the last `atlas-outcome` block out of an agent's CLI output and
 * return a validated `IRunOutcome`. Returns null on:
 *   - missing block
 *   - missing/invalid `outcome` field
 *   - malformed body structure
 *
 * The runner consumes the null path as `'asked_question'`.
 */
export function parseRunOutcome(outputText: string | null | undefined, liftedText?: string | null): IRunOutcome | null {
    // `liftedText` is the dialect's final text (`API_DIALECTS[…].finalText`),
    // passed by the caller so this file needs no dialect import. Without it:
    // Claude stream-json is lifted from its final `type:result` event
    // (JSON-decoded text has real newlines), else the raw output is scanned
    // (Copilot CLI / plaintext fixtures).
    const scanText = liftedText ?? (outputText ? (extractClaudeResultText(outputText) ?? outputText) : null);
    if (!scanText) return null;
    const body = extractBlockBody(scanText);
    if (body === null) return null;
    const fields = splitFields(body);
    if (fields.length === 0) return null;

    let kind: RunOutcomeKind | null = null;
    let summary: string | undefined;
    let reason: string | undefined;
    let checklist: IRunOutcomeChecklistItem[] | undefined;
    let outputs: Record<string, string> | undefined;

    for (const f of fields) {
        if (f.key === 'outcome') {
            const v = unquote(f.value).toLowerCase();
            if ((VALID_OUTCOMES as ReadonlyArray<string>).includes(v)) {
                kind = v as RunOutcomeKind;
            }
        } else if (f.key === 'summary') {
            const v = f.value.trim();
            if (v.length > 0) summary = v;
        } else if (f.key === 'reason') {
            const v = f.value.trim();
            if (v.length > 0) reason = v;
        } else if (f.key === 'outputs') {
            const parsed = parseOutputsBlock(f.value);
            if (Object.keys(parsed).length > 0) outputs = parsed;
        } else if (f.key === 'checklist') {
            const items = parseChecklist(f.value);
            if (items.length > 0) checklist = items;
        }
    }

    if (kind === null) return null;
    const out: IRunOutcome = { kind };
    if (summary !== undefined) out.summary = summary;
    if (reason !== undefined) out.reason = reason;
    if (checklist !== undefined) out.checklist = checklist;
    if (outputs !== undefined) out.outputs = outputs;
    return out;
}
