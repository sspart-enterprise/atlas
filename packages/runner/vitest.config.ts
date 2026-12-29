// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
        globals: false,
        testTimeout: 30_000,
        env: {
            // A simulated agent step finishes in a blink instead of ~3 s.
            ATLAS_RUNNER_SIM_STEP_MS: '20',
        },
        coverage: {
            provider: 'v8',
            reporter: ['text', 'json-summary'],
            include: ['src/**/*.ts'],
            exclude: ['src/**/*.test.ts', 'src/cli.ts'],
            // 2026-10-28 (runner coverage push) — measured on a clean run of
            // 15 files / 82 tests (Windows 11, real git + node-pty):
            //   lines 100 / stmts 99.37 / funcs 97.42 / branches 95.69
            // Thresholds are measured-minus-0.5pp (v8 jitter allowance), floor 95.
            // cli.ts stays excluded: cli.test.ts drives it as a real process.
            thresholds: {
                lines: 99.5,
                statements: 98.8,
                functions: 96.9,
                branches: 95.1,
            },
        },
    },
});
