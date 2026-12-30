// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IRunnerCapabilities, IRunnerGitIdentity } from '@atlas/shared';

// A leaf on purpose: `runners.ts` and `runner-rpc.ts` both read it, and runner-rpc → principal → runners is a cycle.

/**
 * Capabilities as stored or sent, with every field a protocol-6 runner reports. A row written by an
 * older runner (offline since the upgrade) has no tools, env keys or AI-CLI logins: those read as
 * empty, and a missing login as `null` ("not checked"). Null when there is nothing usable.
 */
export function normalizeCapabilities(raw: unknown): IRunnerCapabilities | null {
    if (!raw || typeof raw !== 'object') return null;
    const c = raw as Partial<IRunnerCapabilities>;
    const login = (c.logged_in ?? {}) as Partial<IRunnerCapabilities['logged_in']>;
    const bool = (v: unknown) => v === true;
    const tri = (v: unknown) => (typeof v === 'boolean' ? v : null);
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    const record = (v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
            : {};
    return {
        claude: bool(c.claude),
        copilot: bool(c.copilot),
        ollama: bool(c.ollama),
        codex: bool(c.codex),
        gemini: bool(c.gemini),
        opencode: bool(c.opencode),
        gh: bool(c.gh),
        glab: bool(c.glab),
        git: bool(c.git),
        versions: record(c.versions),
        logged_in: {
            gh: tri(login.gh),
            glab: tri(login.glab),
            claude: tri(login.claude),
            codex: tri(login.codex),
            copilot: tri(login.copilot),
            gemini: tri(login.gemini),
            opencode: tri(login.opencode),
        },
        simulated: bool(c.simulated),
        arch: typeof c.arch === 'string' ? c.arch : '',
        tools: record(c.tools),
        env_keys: strings(c.env_keys),
        env_file: typeof c.env_file === 'string' ? c.env_file : '',
        probed_at: typeof c.probed_at === 'string' ? c.probed_at : '',
        git_identities: Array.isArray(c.git_identities)
            ? c.git_identities.filter((i: Partial<IRunnerGitIdentity> | null) => typeof i?.name === 'string' && (i.type === 'app' || i.type === 'gh')).map(({ name, type }) => ({ name, type }))
            : [],
    };
}
