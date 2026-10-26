import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './passwords.js';

describe('passwords', () => {
    it('verifies the password it hashed', async () => {
        const stored = await hashPassword('correct horse battery');
        expect(stored).toMatch(/^scrypt\$16384\$8\$1\$[^$]+\$[^$]+$/);
        expect(await verifyPassword('correct horse battery', stored)).toBe(true);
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
