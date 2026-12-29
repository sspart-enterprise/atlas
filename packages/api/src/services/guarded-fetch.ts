// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { isTestRun } from './git-providers/host-env.js';
import { assertOutboundHost, guardedLookupFor } from './outbound-guard.js';

export interface IGuardedInit {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs: number;
    /** false: also refuse RFC 1918, fc00::/7 and CGNAT, for a URL a member chose for themselves. Default true (an admin's or a tracker's host). */
    allowPrivate?: boolean;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * fetch() for a URL someone outside the server chose (a member's webhook, a
 * Jira site, a link inside a Teams activity), on log-sink-webhook.ts's rules:
 * https only, with no credentials in the URL; never an address the outbound
 * guard refuses, checked at connect time so a rebinding DNS answer can't slip
 * in; redirects are never followed, since the Location could name any host.
 * Plain http only to loopback on a test run (the e2e fakes). Global fetch
 * can't take a custom lookup without undici, so this is node:http(s).
 */
export async function guardedFetch(target: string, init: IGuardedInit): Promise<Response> {
    const url = new URL(target);
    const testLoopback = url.protocol === 'http:' && isTestRun() && LOOPBACK.has(url.hostname);
    if ((url.protocol !== 'https:' && !testLoopback) || url.username || url.password) {
        throw new Error(`${url.origin} is not an https:// URL without credentials, which Atlas does not send to`);
    }
    // Node skips `lookup` for an IP literal, so a literal host is checked here; a name is checked by guardedLookup.
    const allowPrivate = init.allowPrivate ?? true;
    const hostname = assertOutboundHost(url.hostname, allowPrivate);
    const signal = AbortSignal.timeout(init.timeoutMs);
    return new Promise<Response>((resolve, reject) => {
        const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
            {
                hostname,
                port: url.port || (url.protocol === 'https:' ? 443 : 80),
                path: `${url.pathname}${url.search}`,
                method: init.method ?? 'GET',
                headers: init.headers ?? {},
                lookup: guardedLookupFor(allowPrivate),
                // No pooled socket: every request connects through the guarded lookup afresh.
                agent: false,
                signal,
            },
            (res) => {
                const status = res.statusCode ?? 0;
                if (status >= 300 && status < 400) {
                    res.destroy();
                    return reject(new Error(`redirects are not followed (HTTP ${status})`));
                }
                const headers = new Headers();
                for (const [k, v] of Object.entries(res.headers)) for (const one of [v ?? []].flat()) headers.append(k, one);
                try {
                    const empty = status === 204 || status === 205 || init.method === 'HEAD';
                    resolve(new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), { status, headers }));
                } catch (err) {
                    res.destroy();
                    reject(err as Error);
                }
            },
        );
        req.on('error', reject);
        req.end(init.body);
    });
}
