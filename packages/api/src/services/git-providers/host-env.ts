// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// ADR 0036 — one host per git provider per install, from an env var. Shared by
// every provider so the host check and the test-only API override are one code
// path: the override is the guard that keeps a token on its own host.

const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/;

/** `process.env[name]` trimmed + lower-cased, `fallback` when blank; throws `<name> must be a bare hostname, for example <example>`. */
export function envHost(name: string, fallback: string, example: string): string {
    const host = (process.env[name] ?? '').trim().toLowerCase() || fallback;
    if (!HOST_RE.test(host)) {
        throw new Error(`${name} must be a bare hostname, for example ${example}`);
    }
    // URL drops the default port, so `host:443` compares equal to a parsed repo URL's host.
    return new URL(`https://${host}`).host;
}

// Test-only: the e2e stack points a provider's API at a fake on loopback
// (e2e/flows/github-issues-bridge.spec.ts). Honoured only on a test run
// (ATLAS_E2E=1 or NODE_ENV=test), never under NODE_ENV=production, and only
// for a loopback URL, so no setting of it can send a token to another host.
// Set anywhere else it stops every call to that provider rather than being ignored.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** A test run: `ATLAS_E2E=1` or `NODE_ENV=test`, never `NODE_ENV=production`. Gates every loopback-only test exception (git provider overrides, the log-sink outbound guard). */
export function isTestRun(): boolean {
    return (process.env['ATLAS_E2E'] === '1' || process.env['NODE_ENV'] === 'test') && process.env['NODE_ENV'] !== 'production';
}

/** The loopback-only, test-run-only API override in `name`; null when unset; throws `<name> is a test-only override: …` otherwise. */
export function testApiBase(name: string, example: string): string | null {
    const raw = (process.env[name] ?? '').trim();
    if (!raw) return null;
    const testRun = isTestRun();
    let u: URL | null = null;
    try {
        u = new URL(raw);
    } catch {
        u = null;
    }
    if (!testRun || !u || (u.protocol !== 'http:' && u.protocol !== 'https:') || !LOOPBACK.has(u.hostname) || u.username || u.password) {
        throw new Error(`${name} is a test-only override: it needs ATLAS_E2E=1 (not NODE_ENV=production) and a loopback URL such as ${example}`);
    }
    return raw.replace(/\/+$/, '');
}
