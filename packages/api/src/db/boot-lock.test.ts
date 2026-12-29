// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { databaseUrl } from './migrate.js';
import { withBootLock } from './boot-lock.js';

describe('withBootLock', () => {
    it('f) two boots run one after the other', async () => {
        const order: string[] = [];
        const slow = withBootLock(databaseUrl(), async () => {
            order.push('a+');
            await sleep(200);
            order.push('a-');
        });
        await sleep(50);
        await withBootLock(databaseUrl(), async () => {
            order.push('b');
        });
        await slow;
        expect(order).toEqual(['a+', 'a-', 'b']);
    });

    it('releases the lock when fn throws', async () => {
        await expect(withBootLock(databaseUrl(), async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
        await expect(withBootLock(databaseUrl(), async () => 'ok')).resolves.toBe('ok');
    });
});
