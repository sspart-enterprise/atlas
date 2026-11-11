import { randomBytes, createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';
import { join } from 'node:path';
import { platform } from 'node:os';

const ALGO = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Atlas's per-machine data folder (Jira attachment copies). */
export function dataDir(): string {
    const override = process.env['ATLAS_DATA_DIR'];
    return (
        override ??
        (platform() === 'win32'
            ? join(
                  process.env['APPDATA'] ??
                      join(process.env['USERPROFILE'] ?? '.', 'AppData', 'Roaming'),
                  'Atlas'
              )
            : // The non-win32 branch is unreachable on Windows CI where tests run.
              /* v8 ignore next */
              join(process.env['HOME'] ?? '.', '.config', 'Atlas'))
    );
}

const MASTER_KEY_ERROR = 'ATLAS_MASTER_KEY must be base64 of exactly 32 bytes';

let cached: { raw: string; key: Buffer } | null = null;

/**
 * The deployment secret every at-rest value is sealed under. It
 * comes from the environment (an env var or a k8s secret), never from the
 * machine, so a server image moves between hosts without orphaning its data.
 * Read per call and cached by value: tests swap it.
 */
function masterKey(): Buffer {
    const raw = process.env['ATLAS_MASTER_KEY'] ?? '';
    if (cached?.raw === raw) return cached.key;
    const key = Buffer.from(raw, 'base64');
    if (key.length !== KEY_BYTES || key.toString('base64') !== raw.trim()) {
        throw new Error(MASTER_KEY_ERROR);
    }
    cached = { raw, key };
    return key;
}

/** Boot-time check so a bad key fails the deploy, not the first decrypt. */
export function assertMasterKey(): void {
    masterKey();
}

/** A purpose-bound key (HMAC, cookie signing) derived from the master key. */
export function deriveSubkey(label: string): Buffer {
    return Buffer.from(
        hkdfSync('sha256', masterKey(), Buffer.from('atlas-master-key-v1'), Buffer.from(label), KEY_BYTES),
    );
}

export function encrypt(plain: string): string {
    const key = masterKey();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGO, key, iv);
    const ct = Buffer.concat([cipher.update(plain, 'utf-8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, ct]).toString('base64');
}

export function decrypt(b64: string): string {
    const key = masterKey();
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < IV_BYTES + TAG_BYTES + 1) throw new Error('ciphertext too short');
    const iv = buf.subarray(0, IV_BYTES);
    const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const ct = buf.subarray(IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf-8');
}

export function fingerprint(token: string): string {
    const tail = token.slice(-4);
    const prefix = token.startsWith('ghp_')
        ? 'ghp_'
        : token.startsWith('github_pat_')
          ? 'gpat_'
          : token.startsWith('glpat-')
            ? 'glpat_'
            : 'tok_';
    return `${prefix}${'•'.repeat(16)}${tail}`;
}
