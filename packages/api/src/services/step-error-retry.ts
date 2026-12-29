// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Whether a workflow step that ended in `error` is worth one automatic retry
// before the run parks with the Owner.
//
// Pure, like `gate-check-routing.ts`: the engine owns the timer, the respawn
// and the park; this file only reads the step's stored output and says
// "transient" or "permanent". The bias is toward retrying — a crash with no
// recognisable cause (the API restarted under it, the CLI died, the network
// dropped) usually goes away on its own, and the cost of being wrong is one
// extra step before the park that would have happened anyway. The list below
// is only the failures a second attempt cannot fix: the binary is not there,
// the CLI is not signed in, the account cannot pay, the agent is gone.
//
// The not-signed-in lines are `CLI_LOGIN_PATTERNS`, shared with the failure hints so a step that
// parks for a login gets the login fix.
import { CLI_LOGIN_PATTERNS } from './failure-hints.js';

const PERMANENT_PATTERNS: RegExp[] = [
    // The runner's typed marker for ENOENT (`classifyRunError`), and the raw
    // spawn error when it is untagged.
    /\[error-kind:cli_not_installed/,
    /\bspawn\b.*\bENOENT\b/,
    /command not found/i,
    // Not signed in / bad key / expired token.
    ...CLI_LOGIN_PATTERNS.map((p) => p.re),
    /credit balance is too low/i,
    // `spawnNode`'s own refusal — the Owner has to reinstall or re-enable it.
    /is missing or inactive/,
];

export function isRetryableStepError(outputText: string | null | undefined): boolean {
    const text = outputText ?? '';
    return !PERMANENT_PATTERNS.some((p) => p.test(text));
}
