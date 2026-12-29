// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Gemini model pricing — USD per 1 million tokens, at the paid Gemini API's
// list price for prompts up to 200K tokens.
//
// Source: https://ai.google.dev/gemini-api/docs/pricing, read 2026-11-12.
// Many Gemini CLI users are on a Google-login free tier or Code Assist, where
// the real charge is lower or zero: this is a list-price estimate, so budgets
// err high rather than counting Gemini as $0 (ADR 0047).
// ponytail: one tier only; prompts over 200K tokens bill higher on Pro. Add a
// tier when a pilot shows long-context runs.
//
// The rows are the two models migration 032 seeds (DEFAULT_GEMINI_MODEL and
// DEFAULT_GEMINI_FLASH_MODEL in @google/gemini-cli 0.68.0) plus the flash-lite
// model the CLI calls internally (BASE_GEMINI_FLASH_LITE_MODEL: routing, loop
// checks), which shows up in `result.stats.models`. When any changes, add its row.

interface GeminiModelPrices {
    /** USD per 1M uncached input tokens. */
    input: number;
    /** USD per 1M output tokens, thinking included. */
    output: number;
    /** USD per 1M cached input tokens. */
    cache_read: number;
}

// ponytail: price unverified for gemini-3.5-flash (pilot P11); this is the
// Gemini 3 Flash list price, the nearest published row.
const FLASH: GeminiModelPrices = { input: 0.5, output: 3.0, cache_read: 0.05 };
// ponytail: price unverified for gemini-3.1-flash-lite (pilot P11); this is
// the Gemini 2.5 Flash-Lite list price, the nearest published row.
const FLASH_LITE: GeminiModelPrices = { input: 0.1, output: 0.4, cache_read: 0.025 };

const GEMINI_MODEL_PRICING: Record<string, GeminiModelPrices> = {
    'gemini-2.5-pro': { input: 1.25, output: 10.0, cache_read: 0.125 },
    'gemini-3.5-flash': FLASH,
    'gemini-3.1-flash-lite': FLASH_LITE,
};

const DEAREST: GeminiModelPrices = Object.values(GEMINI_MODEL_PRICING).reduce((a, b) => (b.output > a.output ? b : a));

/**
 * The price row for a model. A name the table lacks but whose family is clear
 * (`gemini-3-flash-preview`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`) is
 * priced at its family's row; anything else (a pro preview, `auto-*`, a model
 * added in the registry) at the dearest row.
 * ponytail: so a budget errs high instead of letting the run count $0, though
 * 3.x pro previews list above 2.5 Pro; add the model's row to price it exactly.
 */
export function geminiPrices(model: string): GeminiModelPrices {
    const exact = GEMINI_MODEL_PRICING[model];
    if (exact) return exact;
    // flash-lite before flash: every flash-lite name also contains "flash".
    if (model.includes('flash-lite')) return FLASH_LITE;
    if (model.includes('flash')) return FLASH;
    return DEAREST;
}
