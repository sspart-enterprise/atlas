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
        },
    },
});
