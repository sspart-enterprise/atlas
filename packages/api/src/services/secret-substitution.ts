// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// 2026-06-10 — `${variable.KEY}` placeholder substitution for the
// per-project setup-script runner.
//
// The user authors a `.sh` or `.ps1` body on the project (see migration
// 004 for storage). Before execution the orchestrator merges the global
// `environment_secrets` map with the per-project `project_env_vars`
// map (project wins on key collision) and runs `substitute` against
// the script body. Unknown keys throw `UnknownSecretError` and the
// runner records `agent_runs.status='setup_failed'` without spawning
// the CLI.
//
// Identifier rule: keys must match `[A-Za-z_][A-Za-z0-9_]*` — the same
// shape PowerShell / bash accept for variable names. The regex
// deliberately rejects bare `${X}` (no namespace), wrong namespaces
// like `${env.X}`, and empty `${variable.}` so the syntax is
// unambiguous and shell `${var}` expansion stays intact.

export class UnknownSecretError extends Error {
    constructor(readonly key: string) {
        super(`Unknown secret: \${variable.${key}}`);
        this.name = 'UnknownSecretError';
    }
}

const PLACEHOLDER_RE = /\$\{variable\.([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function substitute(template: string, vars: ReadonlyMap<string, string>): string {
    return template.replace(PLACEHOLDER_RE, (_match, key: string) => {
        const value = vars.get(key);
        if (value === undefined) throw new UnknownSecretError(key);
        return value;
    });
}

/** Shorter values are never masked: masking `"1"` would garble every digit with no real protection. */
export const REDACT_MIN_LENGTH = 4;

/** The distinct maskable values `template` substitutes; a key missing from `vars` is skipped (`substitute` reports it). */
export function referencedValues(template: string, vars: ReadonlyMap<string, string>): string[] {
    const values = new Set<string>();
    for (const [, key] of template.matchAll(PLACEHOLDER_RE)) {
        const value = vars.get(key as string);
        if (value !== undefined && value.length >= REDACT_MIN_LENGTH) values.add(value);
    }
    return [...values];
}

/** Later tiers win: pass them org, project, repo. */
export function mergeSecrets(...tiers: Array<ReadonlyMap<string, string> | undefined>): Map<string, string> {
    const merged = new Map<string, string>();
    for (const tier of tiers) {
        if (tier) for (const [k, v] of tier) merged.set(k, v);
    }
    return merged;
}
