// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IRepoListing } from '@atlas/shared';

// The Add repo picker's list (`GitProvider.listRepos`). Each host's rows are
// untyped JSON, so every field is checked here before it reaches the client.

/** The most repos one list returns; the picker asks for a narrower search past it. */
export const REPO_LIST_CAP = 200;
/** Pages scanned when the host cannot filter by name itself (GitHub): 1000 repos at 100 a page. */
export const REPO_LIST_PAGES = 10;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** An https URL without userinfo or a trailing slash; null for anything else. */
function httpsCloneUrl(href: unknown): string | null {
    const s = str(href);
    if (!s) return null;
    try {
        const u = new URL(s);
        if (u.protocol !== 'https:') return null;
        u.username = '';
        u.password = '';
        return u.toString().replace(/\/+$/, '');
    } catch {
        return null;
    }
}

/** One listing from a host's fields; null when a required one is missing. */
export function repoListing(raw: { owner: unknown; name: unknown; full_name: unknown; clone_url: unknown; default_branch: unknown; private: unknown }): IRepoListing | null {
    const owner = str(raw.owner);
    const name = str(raw.name);
    const fullName = str(raw.full_name);
    const cloneUrl = httpsCloneUrl(raw.clone_url);
    if (!owner || !name || !fullName || !cloneUrl) return null;
    return { owner, name, full_name: fullName, clone_url: cloneUrl, default_branch: str(raw.default_branch), private: raw.private === true };
}

/** `rows` mapped through `toListing`, the unusable ones dropped, filtered by `q` on the full name (case-insensitive). */
export function listings<T>(rows: unknown, toListing: (row: T) => IRepoListing | null, q = ''): IRepoListing[] {
    if (!Array.isArray(rows)) return [];
    const needle = q.toLowerCase();
    return (rows as T[]).flatMap((row) => {
        const l = row && typeof row === 'object' ? toListing(row) : null;
        return l && l.full_name.toLowerCase().includes(needle) ? [l] : [];
    });
}
