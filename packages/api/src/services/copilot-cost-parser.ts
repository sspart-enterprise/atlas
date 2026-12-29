// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { CostFields } from './claude-cost-parser.js';

// Copilot CLI's `--output-format json` does NOT expose either an AI
// credit total or input-token count — only `usage.premiumRequests`
// (count of model API calls). To match the dollar amount shown in
// Copilot's text-mode summary ("AI Credits 7.99") we estimate AI
// credits from `premiumRequests * CREDITS_PER_PREMIUM_REQUEST[model]`,
// then convert to USD at the Owner-confirmed rate of $0.01 per credit
// (2026-06-01). The multiplier table is seeded from observed text-mode
// runs — the smoke-test ping on `claude-sonnet-4.6` consumed 7.99
// credits per 1 premium request, so ~8 is the right starting point.
// Unknown models fall back to 1 (lower bound; will under-report cost).
// Tune this table when the user reports a model's text-mode credit
// total diverging from `premiumRequests * multiplier`.
const COPILOT_USD_PER_CREDIT = 0.01;
// Workstream #6 (2026-06-02) — the per-model `premiumRequests × multiplier`
// credit estimate was removed. When the stderr `AI Credits` line is absent,
// credits stays null and the UI hides the cost row entirely (matches Claude's
// behavior on runs without a `result` event). Better to show nothing than a
// "$0.01 ~ from 1 premium request" string that misrepresents short runs.

// Copilot CLI emits a human-readable stderr summary at the end of every
// non-trivial run, captured into `output_text` via the `[stderr]`
// prefix. The summary has up to three lines we care about:
//
//   [stderr] Changes    +223 -37
//   [stderr] AI Credits 119 (9m 5s)
//   [stderr] Tokens     ↑ 2.4m (2.3m cached) • ↓ 17.3k (2.4k reasoning)
//
// These are authoritative for cost (AI Credits is the real billed
// count, NOT a multiplier of `usage.premiumRequests`) and for the full
// token breakdown the JSONL stream doesn't expose (input tokens, cache
// reads, reasoning tokens). The summary may be absent on very short
// runs — we fall back to the JSONL `premiumRequests * multiplier`
// estimate for credits, and leave token fields null.
const COPILOT_CREDITS_RE = /\bAI Credits\s+([\d.]+)/i;
// Captures `↑ <input> (<cached> cached) • ↓ <output> (<reasoning> reasoning)`.
// All four token slots use Copilot's short-form notation (1.5k, 2.4m).
// `cached` and `reasoning` groups are optional — they only appear when
// the values are non-zero.
// The `(X cached)` group also accepts `(X cached, Y written)` — Copilot
// CLI added the `written` breakdown around 2026-06; the `(?:,[^)]*)?`
// non-capturing tail swallows it (and any future extra fields inside
// the same parens) without affecting the captured cached number.
const COPILOT_TOKENS_RE = /↑\s*([\d.]+[kKmM]?)(?:\s*\(([\d.]+[kKmM]?)\s*cached(?:,[^)]*)?\))?\s*•\s*↓\s*([\d.]+[kKmM]?)(?:\s*\(([\d.]+[kKmM]?)\s*reasoning\))?/;

function parseShortFormCount(s: string | undefined): number | null {
    if (!s) return null;
    const m = s.match(/^([\d.]+)([kKmM]?)$/);
    if (!m || !m[1]) return null;
    const base = Number(m[1]);
    if (!Number.isFinite(base)) return null;
    const unit = (m[2] ?? '').toLowerCase();
    const multiplier = unit === 'k' ? 1_000 : unit === 'm' ? 1_000_000 : 1;
    return Math.round(base * multiplier);
}

// Parses Copilot CLI's `--output-format json` NDJSON plus the stderr
// summary. Source-of-truth order:
//   1. **AI Credits line** in stderr (authoritative credit count) — use
//      `credits * $0.01` for USD.
//   2. **`result.usage.premiumRequests`** in JSONL (count of API calls) —
//      multiply by the per-model factor as a fallback estimate when
//      stderr didn't surface the AI Credits line (short runs, dry-runs).
//   3. **`assistant.message.data.outputTokens`** (per turn) — accumulate
//      for the total output-token display.
// Returns null when no `result` event is present (CLI crash, simulated
// run, partial output).
export function parseCopilotCostFromOutput(output: string): CostFields | null {
    let outputTokensJsonl: number | null = null;
    let sawResult = false;
    let stderrCredits: number | null = null;
    // Token breakdown extracted from the `Tokens ↑ X (Y cached) • ↓ Z
    // (W reasoning)` stderr line. When present these override the JSONL
    // `assistant.message.outputTokens` sum because they include
    // reasoning tokens and the full input/cache breakdown the JSONL
    // doesn't expose.
    let stderrInputTotal: number | null = null;
    let stderrCacheRead: number | null = null;
    let stderrOutput: number | null = null;

    for (const raw of output.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('[stderr]')) {
            const cm = line.match(COPILOT_CREDITS_RE);
            if (cm && cm[1]) {
                const parsed = Number(cm[1]);
                if (Number.isFinite(parsed)) stderrCredits = parsed;
            }
            const tm = line.match(COPILOT_TOKENS_RE);
            if (tm) {
                stderrInputTotal = parseShortFormCount(tm[1]);
                stderrCacheRead = parseShortFormCount(tm[2]);
                stderrOutput = parseShortFormCount(tm[3]);
                // tm[4] is the reasoning-token count; not stored (yet) — it's
                // a subset of the output total Copilot already reports.
            }
            continue;
        }
        if (!line.startsWith('{')) continue;
        try {
            const obj = JSON.parse(line) as Record<string, unknown>;
            const type = obj['type'];
            if (type === 'assistant.message') {
                const data = obj['data'] as Record<string, unknown> | undefined;
                const t = typeof data?.['outputTokens'] === 'number' ? (data['outputTokens'] as number) : null;
                if (t !== null) outputTokensJsonl = (outputTokensJsonl ?? 0) + t;
            } else if (type === 'result') {
                sawResult = true;
            }
        } catch {
            /* skip malformed line */
        }
    }
    if (!sawResult && stderrCredits === null) return null;

    // Credit / cost — populated ONLY when the stderr authoritative
    // `AI Credits N` line landed. Short runs that exit before the stats
    // summary prints get null for both, and the UI hides the cost row
    // entirely (same shape as a Claude run that didn't emit a `result`).
    const credits: number | null = stderrCredits;
    const totalCostUsd =
        credits !== null ? Number((credits * COPILOT_USD_PER_CREDIT).toFixed(4)) : null;

    // Token calculation — prefer the stderr summary (which exposes the
    // full input/cache/output breakdown). Fall back to the JSONL
    // `assistant.message.outputTokens` sum when the summary is absent.
    let inputTokens: number | null = null;
    let cacheReadTokens: number | null = null;
    let outputTokens: number | null = outputTokensJsonl;
    if (stderrOutput !== null || stderrInputTotal !== null) {
        // The `↑ X` total is uncached + cached input combined; the AI
        // Usage card's `Context` row already adds those columns, so we
        // store the breakdown the same way Claude does: `input_tokens`
        // holds NEW (uncached) input; `cache_read_tokens` holds cached
        // input. When `cached` isn't present, treat the whole ↑ value as
        // new input.
        if (stderrInputTotal !== null) {
            inputTokens = stderrCacheRead !== null
                ? Math.max(0, stderrInputTotal - stderrCacheRead)
                : stderrInputTotal;
            cacheReadTokens = stderrCacheRead;
        }
        if (stderrOutput !== null) outputTokens = stderrOutput;
    }

    return {
        total_cost_usd: totalCostUsd,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        cache_creation_tokens: null, // Copilot's billing has no cache-creation concept.
        cache_read_tokens: cacheReadTokens,
        credits,
    };
}
