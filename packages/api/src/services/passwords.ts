import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// scrypt from node:crypto (spec §3.1: no new dependency). Parameters are
// stored with the hash so they can be raised later without breaking old rows.
const N = 16384;
const R = 8;
const P = 1;
const KEY_LEN = 64;

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scrypt(password, salt, KEY_LEN, { N: n, r, p, maxmem: 256 * n * r }, (err, key) =>
            err ? reject(err) : resolve(key),
        );
    });
}

/** `scrypt$N$r$p$<salt b64>$<hash b64>` */
export async function hashPassword(plain: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await derive(plain, salt, N, R, P);
    return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [n, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
    const salt = Buffer.from(parts[4] ?? '', 'base64');
    const expected = Buffer.from(parts[5] ?? '', 'base64');
    if (![n, r, p].every((v) => Number.isInteger(v) && v > 0) || salt.length === 0 || expected.length !== KEY_LEN) {
        return false;
    }
    try {
        return timingSafeEqual(await derive(plain, salt, n, r, p), expected);
    } catch {
        return false;
    }
}
