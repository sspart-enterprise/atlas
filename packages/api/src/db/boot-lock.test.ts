import { afterAll, describe, expect, it } from 'vitest';
import Knex from 'knex';
import { setTimeout as sleep } from 'node:timers/promises';
import knexConfig from './knex-config.js';
import { withBootLock } from './boot-lock.js';

const knexA = Knex(knexConfig);
const knexB = Knex(knexConfig);

afterAll(async () => {
    await knexA.destroy();
    await knexB.destroy();
});

describe('withBootLock', () => {
    it('f) two boots run one after the other', async () => {
        const order: string[] = [];
        const slow = withBootLock(knexA, async () => {
            order.push('a+');
            await sleep(200);
            order.push('a-');
        });
        await sleep(50);
        await withBootLock(knexB, async () => {
            order.push('b');
        });
        await slow;
        expect(order).toEqual(['a+', 'a-', 'b']);
    });

    it('releases the lock when fn throws', async () => {
        await expect(withBootLock(knexA, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
        await expect(withBootLock(knexB, async () => 'ok')).resolves.toBe('ok');
    });
});
