// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { hashPassword, needsRehash, verifyPassword as verifyCurrent } from '@sspart/server/crypto';

export { hashPassword, needsRehash };

const V3_KEY_LEN = 64;

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scrypt(password, salt, V3_KEY_LEN, { N: n, r, p, maxmem: 256 * n * r }, (err, key) => (err ? reject(err) : resolve(key)));
    });
}

/** `scrypt$N$r$p$<salt b64>$<hash b64>`, written before v4; `loginLocal` replaces it at the next sign-in. */
async function verifyV3(plain: string, stored: string): Promise<boolean> {
    const parts = stored.split('$');
    if (parts.length !== 6) return false;
    const [n, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
    const salt = Buffer.from(parts[4] ?? '', 'base64');
    const expected = Buffer.from(parts[5] ?? '', 'base64');
    if (![n, r, p].every((v) => Number.isInteger(v) && v > 0) || salt.length === 0 || expected.length !== V3_KEY_LEN) return false;
    try {
        const ok = timingSafeEqual(await derive(plain, salt, n, r, p), expected);
        // Half the cost of a current hash. Without the second pass, response
        // time would tell an old account from an unknown email.
        await derive(plain, randomBytes(16), n, r, p);
        return ok;
    } catch {
        return false;
    }
}

export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
    return stored.startsWith('scrypt$') ? verifyV3(plain, stored) : verifyCurrent(plain, stored);
}
