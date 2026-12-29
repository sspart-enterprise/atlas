// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword, needsRehash, verifyPassword } from './passwords.js';

describe('passwords', () => {
    it('verifies the password it hashed', async () => {
        const stored = await hashPassword('correct horse battery');
        expect(stored).toMatch(/^\$scrypt\$32768\$8\$1\$[^$]+\$[^$]+$/);
        expect(await verifyPassword('correct horse battery', stored)).toBe(true);
    });

    it('verifies a hash written before v4, and marks it for replacement', async () => {
        const salt = Buffer.from('atlas-v3-salt-16');
        const stored = `scrypt$16384$8$1$${salt.toString('base64')}$${scryptSync('correct horse battery', salt, 64, { N: 16384, r: 8, p: 1 }).toString('base64')}`;
        expect(await verifyPassword('correct horse battery', stored)).toBe(true);
        expect(await verifyPassword('correct horse batterz', stored)).toBe(false);
        expect(needsRehash(stored)).toBe(true);
        expect(needsRehash(await hashPassword('x'))).toBe(false);
    });

    it('rejects a wrong password', async () => {
        const stored = await hashPassword('correct horse battery');
        expect(await verifyPassword('correct horse batterz', stored)).toBe(false);
    });

    it('salts: two hashes of the same password differ', async () => {
        expect(await hashPassword('same-password')).not.toBe(await hashPassword('same-password'));
    });

    it.each(['', 'plain', 'scrypt$1$2$3$x', 'bcrypt$16384$8$1$AAAA$BBBB', 'scrypt$16384$8$1$AAAA$'])(
        'returns false for a malformed stored hash %j',
        async (stored) => {
            expect(await verifyPassword('anything', stored)).toBe(false);
        },
    );
});
