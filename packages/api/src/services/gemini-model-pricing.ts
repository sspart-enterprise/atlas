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
// The rows are the two models migration 032 seeds: DEFAULT_GEMINI_MODEL and
// DEFAULT_GEMINI_FLASH_MODEL in @google/gemini-cli 0.68.0. When either changes,
// add its row here.

interface GeminiModelPrices {
    /** USD per 1M uncached input tokens. */
    input: number;
    /** USD per 1M output tokens, thinking included. */
    output: number;
    /** USD per 1M cached input tokens. */
    cache_read: number;
}

const GEMINI_MODEL_PRICING: Record<string, GeminiModelPrices> = {
    'gemini-2.5-pro': { input: 1.25, output: 10.0, cache_read: 0.125 },
    // ponytail: price unverified for gemini-3.5-flash (pilot P11); this is the
    // Gemini 3 Flash list price, the nearest published row.
    'gemini-3.5-flash': { input: 0.5, output: 3.0, cache_read: 0.05 },
};

const DEAREST: GeminiModelPrices = Object.values(GEMINI_MODEL_PRICING).reduce((a, b) => (b.output > a.output ? b : a));

/**
 * The price row for a model. An unknown model (a preview, an alias the CLI
 * resolved, a model added in the registry) is priced at the dearest row.
 * ponytail: so a budget errs high instead of letting the run count $0; add
 * the model's row to price it exactly.
 */
export function geminiPrices(model: string): GeminiModelPrices {
    return GEMINI_MODEL_PRICING[model] ?? DEAREST;
}
