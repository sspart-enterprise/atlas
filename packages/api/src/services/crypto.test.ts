// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it } from 'vitest';
import { createCipheriv, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { assertMasterKey, dataDir, decrypt, deriveSubkey, encrypt, fingerprint } from './crypto.js';

const TEST_KEY = process.env['ATLAS_MASTER_KEY'];

afterEach(() => {
    process.env['ATLAS_MASTER_KEY'] = TEST_KEY;
});

describe('crypto', () => {
    describe('encrypt / decrypt round-trip', () => {
        it('decrypts back to the original plaintext', () => {
            const plain = 'hello-world-secret';
            const cipher = encrypt(plain);
            expect(cipher).not.toBe(plain);
            expect(decrypt(cipher)).toBe(plain);
        });

        it('reads a value sealed before v4, even one that starts like a current one', () => {
            for (const iv of [randomBytes(12), Buffer.from([1, 1, ...randomBytes(10)])]) {
                const c = createCipheriv('aes-256-gcm', Buffer.from(process.env['ATLAS_MASTER_KEY']!, 'base64'), iv);
                const ct = Buffer.concat([c.update('old secret'), c.final()]);
                expect(decrypt(Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'))).toBe('old secret');
            }
        });

        it('produces a different ciphertext each call (random IV)', () => {
            expect(encrypt('same')).not.toBe(encrypt('same'));
        });

        it('rejects ciphertext that is too short', () => {
            expect(() => decrypt('aaaa')).toThrowError(/too short/);
        });

        it('rejects tampered ciphertext via GCM auth tag', () => {
            const buf = Buffer.from(encrypt('msg'), 'base64');
            buf[buf.length - 1] = (buf[buf.length - 1] ?? 0) ^ 0xff;
            expect(() => decrypt(buf.toString('base64'))).toThrow();
        });
    });

    describe('ATLAS_MASTER_KEY', () => {
        it('cannot decrypt a value sealed under a different master key', () => {
            const sealed = encrypt('secret');
            process.env['ATLAS_MASTER_KEY'] = randomBytes(32).toString('base64');
            expect(() => decrypt(sealed)).toThrow();
        });

        it('assertMasterKey passes for base64 of 32 bytes', () => {
            expect(() => assertMasterKey()).not.toThrow();
        });

        it.each([
            ['unset', undefined],
            ['not base64 of 32 bytes', 'short'],
            ['31 bytes', randomBytes(31).toString('base64')],
        ])('assertMasterKey throws when the key is %s', (_label, value) => {
            if (value === undefined) delete process.env['ATLAS_MASTER_KEY'];
            else process.env['ATLAS_MASTER_KEY'] = value;
            expect(() => assertMasterKey()).toThrow(
                'ATLAS_MASTER_KEY must be base64 of exactly 32 bytes',
            );
        });

        it('encrypt refuses to run without a valid master key', () => {
            delete process.env['ATLAS_MASTER_KEY'];
            expect(() => encrypt('x')).toThrow(/ATLAS_MASTER_KEY/);
        });
    });

    describe('deriveSubkey', () => {
        it('derives distinct, stable 32-byte keys per label', () => {
            const a = deriveSubkey('a');
            expect(a).toHaveLength(32);
            expect(deriveSubkey('a').equals(a)).toBe(true);
            expect(deriveSubkey('b').equals(a)).toBe(false);
        });

        it('changes when the master key changes', () => {
            const before = deriveSubkey('run-token');
            process.env['ATLAS_MASTER_KEY'] = randomBytes(32).toString('base64');
            expect(deriveSubkey('run-token').equals(before)).toBe(false);
        });
    });

    describe('fingerprint', () => {
        it('prefixes ghp_ tokens with ghp_ + last 4 chars', () => {
            expect(fingerprint('ghp_aaaaaaaaaaaaaaaa1234')).toBe(`ghp_${'•'.repeat(16)}1234`);
        });

        it('prefixes github_pat_ tokens with gpat_', () => {
            expect(fingerprint('github_pat_xxxx9999')).toBe(`gpat_${'•'.repeat(16)}9999`);
        });

        it('f) a glpat- token fingerprints as glpat_ + last 4 chars', () => {
            expect(fingerprint('glpat-aaaaaaaaaaaa7777')).toBe(`glpat_${'•'.repeat(16)}7777`);
        });

        it('falls back to tok_ for unknown prefixes', () => {
            expect(fingerprint('abc1234567xxxx')).toBe(`tok_${'•'.repeat(16)}xxxx`);
        });
    });
});

describe('dataDir', () => {
    const saved = { ATLAS_DATA_DIR: process.env['ATLAS_DATA_DIR'], APPDATA: process.env['APPDATA'], USERPROFILE: process.env['USERPROFILE'] };
    afterEach(() => {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });

    it('honours ATLAS_DATA_DIR', () => {
        process.env['ATLAS_DATA_DIR'] = join('x', 'data');
        expect(dataDir()).toBe(join('x', 'data'));
    });

    it.runIf(process.platform === 'win32')('uses %APPDATA%, then %USERPROFILE%, then the current folder on Windows', () => {
        delete process.env['ATLAS_DATA_DIR'];
        process.env['APPDATA'] = join('C:', 'roam');
        expect(dataDir()).toBe(join('C:', 'roam', 'Atlas'));
        delete process.env['APPDATA'];
        process.env['USERPROFILE'] = join('C:', 'me');
        expect(dataDir()).toBe(join('C:', 'me', 'AppData', 'Roaming', 'Atlas'));
        delete process.env['USERPROFILE'];
        expect(dataDir()).toBe(join('.', 'AppData', 'Roaming', 'Atlas'));
    });
});
