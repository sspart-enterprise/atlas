// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { Request, Response } from 'express';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { promisify } from 'node:util';

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

// Below this a compressed body plus headers isn't worth the CPU.
const MIN_BYTES = 1024;
const COMPRESSIBLE = /json|text\/(?!event-stream)|javascript|xml|svg/;

/**
 * The compressed body for a client that accepts one, with its headers set
 * (ADR 0030); null when `payload` goes out as it is.
 *
 * `/api/tasks` on a 2,100-task workspace was 888 KB on the wire and 26 KB
 * gzipped. Brotli at quality 4 costs about what gzip -6 does and compresses
 * better. Asynchronous: a body that size must not hold up every other request
 * (`@sspart/server`'s `compression` is synchronous and takes event streams too).
 */
export function compressed(req: Request, res: Response, payload: string | Buffer): Promise<Buffer> | null {
    if (res.getHeader('content-encoding')) return null;
    if (!COMPRESSIBLE.test(String(res.getHeader('content-type') ?? ''))) return null;
    const size = Buffer.byteLength(payload);
    if (size < MIN_BYTES) return null;

    res.vary('Accept-Encoding');
    const accept = String(req.headers['accept-encoding'] ?? '');
    if (/\bbr\b/.test(accept)) {
        res.setHeader('content-encoding', 'br');
        return brotli(payload, { params: { [constants.BROTLI_PARAM_QUALITY]: 4, [constants.BROTLI_PARAM_SIZE_HINT]: size } });
    }
    if (/\bgzip\b/.test(accept)) {
        res.setHeader('content-encoding', 'gzip');
        return gzipAsync(payload);
    }
    return null;
}
