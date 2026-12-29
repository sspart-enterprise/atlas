// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// A link from data (a PR URL, a repo URL, a Markdown link) that would run in
// Atlas's origin — `javascript:` / `data:` / `vbscript:`, or a protocol-relative
// `//host` (or `/\host`, which browsers read the same) — is never a link.
export const isSafeHref = (href: string): boolean =>
    /^https?:\/\//i.test(href) || /^mailto:/i.test(href) || /^\/(?![/\\])/.test(href);

/** The href to render, or undefined (an anchor without one is plain text). */
export const safeHref = (href: string | null | undefined): string | undefined => (href && isSafeHref(href) ? href : undefined);
