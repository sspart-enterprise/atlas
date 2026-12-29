// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Runs in each vitest worker before its test file loads (setupFiles), so the
// services' `db` singleton connects to this worker's own clone of the test DB
// (`tests/_global-setup.ts`). Workers then never TRUNCATE each other's rows.
// The on-disk scratch dirs are split the same way.

const pool = process.env['VITEST_POOL_ID'];
if (pool && Number(process.env['ATLAS_TEST_WORKERS']) > 1) {
    const url = new URL(process.env['DATABASE_URL']!);
    url.pathname = `${url.pathname}_w${pool}`;
    process.env['DATABASE_URL'] = url.toString();
    for (const key of ['ATLAS_WORKSPACE_PATH', 'ATLAS_DATA_DIR']) {
        if (process.env[key]) process.env[key] = `${process.env[key]}-w${pool}`;
    }
}
