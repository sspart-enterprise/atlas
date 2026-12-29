// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';
import { readLoadParams } from './tests/load/params.js';

// The load harness (Wave 9): real `main.ts` replicas, protocol-level fake
// runners, Task/SSE/terminal/API drivers (`pnpm -F @atlas/api test:load`).
// Its own database, atlas_test_load: readLoadParams refuses any other (the
// name must hold `_test` and `load`, and must not be TEST_DATABASE_URL or
// RUNNER_E2E_DATABASE_URL), so a bad LOAD_DB_URL stops here before anything
// connects. Never part of `pnpm test` or CI.
const params = readLoadParams(process.env);
// globalSetup (create + migrate + run lock) reads DATABASE_URL from this process.
process.env['DATABASE_URL'] = params.dbUrl;
// One worker on the database itself, not a per-worker clone: the replicas read `params.dbUrl`.
process.env['ATLAS_TEST_WORKERS'] = '1';

// Spread, not mergeConfig: mergeConfig concatenates `include`, which would run the whole api suite.
export default defineConfig({
    ...base,
    test: {
        ...base.test,
        include: ['tests/load/**/*.load.ts'],
        env: { ...base.test?.env, DATABASE_URL: params.dbUrl, ATLAS_EXECUTION: 'runner', ATLAS_TEST_WORKERS: '1' },
        testTimeout: (params.warmupMin + params.durationMin + 15) * 60_000,
        hookTimeout: 120_000,
        fileParallelism: false,
        coverage: { enabled: false },
    },
});
