// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

// The runner end-to-end suite: the real `atlas-runner` CLI as a child process
// against this API in runner mode (`pnpm -F @atlas/api test:runner-e2e`).
// Its own database, so it never waits on (or truncates under) a normal api
// run, and no coverage: it measures the runner process, which v8 in this
// process cannot see.
const url = process.env['RUNNER_E2E_DATABASE_URL'] ?? 'postgres://atlas:atlas@localhost:5500/atlas_test_runnere2e';
// globalSetup (create + migrate + run lock) reads TEST_DATABASE_URL from this process.
process.env['TEST_DATABASE_URL'] = url;

// Spread, not mergeConfig: mergeConfig concatenates `include`, which would run the whole api suite.
export default defineConfig({
    ...base,
    test: {
        ...base.test,
        include: ['tests/runner-e2e/**/*.e2e.ts'],
        env: { ...base.test?.env, DATABASE_URL: url, ATLAS_EXECUTION: 'runner' },
        testTimeout: 180_000,
        hookTimeout: 120_000,
        coverage: { enabled: false },
    },
});
