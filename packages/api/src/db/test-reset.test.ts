// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { testDb } from '../../tests/_pg-db.js';

// truncateAll() keeps the org_settings singleton and resets it column by
// column. A column it misses leaks from one test file into the next one the
// same worker runs: migration 051's OAuth columns did, and an Azure tenant one
// file saved made another's "organizations" URL read "contoso.onmicrosoft.com".
describe('truncateAll resets every org_settings column', () => {
    it('names each one in its UPDATE', async () => {
        const src = readFileSync(new URL('../../tests/_pg-db.ts', import.meta.url), 'utf8');
        const update = src.slice(src.indexOf('UPDATE org_settings SET'), src.indexOf('WHERE id=1'));
        const reset = new Set([...update.matchAll(/([a-z_0-9]+)\s*=/g)].map((m) => m[1]));
        const { rows } = await sql<{ column_name: string }>`
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'org_settings'`.execute(testDb);
        const missing = rows.map((r) => r.column_name).filter((c) => !['id', 'created_at', 'updated_at'].includes(c) && !reset.has(c));
        expect(missing).toEqual([]);
    });
});
