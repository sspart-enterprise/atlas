// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

// config.ts imports './load-env.js' purely for its side effect (loading the
// root .env file via dotenv). Mock it out so config.test.ts doesn't depend
// on a real .env file on disk and doesn't spam console output.
vi.mock('./load-env.js', () => ({}));

describe('loadConfig', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('throws when DATABASE_URL is missing', async () => {
        vi.stubEnv('DATABASE_URL', '');
        const { loadConfig } = await import('./config.js');
        expect(() => loadConfig()).toThrow(/DATABASE_URL is required/);
    });

    it('throws when DATABASE_URL has an invalid scheme', async () => {
        vi.stubEnv('DATABASE_URL', 'mysql://user:pass@localhost:3306/db');
        const { loadConfig } = await import('./config.js');
        expect(() => loadConfig()).toThrow(/DATABASE_URL is required/);
    });

    it('accepts a postgres:// URL', async () => {
        vi.stubEnv('DATABASE_URL', 'postgres://user:pass@localhost:5432/db');
        delete process.env['ATLAS_LOG_LEVEL'];
        delete process.env['NODE_ENV'];
        const { loadConfig } = await import('./config.js');
        const config = loadConfig();
        expect(config.databaseUrl).toBe('postgres://user:pass@localhost:5432/db');
    });

    it('accepts a postgresql:// URL', async () => {
        vi.stubEnv('DATABASE_URL', 'postgresql://user:pass@localhost:5432/db');
        const { loadConfig } = await import('./config.js');
        const config = loadConfig();
        expect(config.databaseUrl).toBe('postgresql://user:pass@localhost:5432/db');
    });

    it('defaults logLevel to info when ATLAS_LOG_LEVEL is unset', async () => {
        vi.stubEnv('DATABASE_URL', 'postgres://user:pass@localhost:5432/db');
        delete process.env['ATLAS_LOG_LEVEL'];
        const { loadConfig } = await import('./config.js');
        expect(loadConfig().logLevel).toBe('info');
    });

    it('uses ATLAS_LOG_LEVEL when it is a recognized level', async () => {
        vi.stubEnv('DATABASE_URL', 'postgres://user:pass@localhost:5432/db');
        vi.stubEnv('ATLAS_LOG_LEVEL', 'debug');
        const { loadConfig } = await import('./config.js');
        expect(loadConfig().logLevel).toBe('debug');
    });

    it('falls back to info when ATLAS_LOG_LEVEL is not a recognized level', async () => {
        vi.stubEnv('DATABASE_URL', 'postgres://user:pass@localhost:5432/db');
        vi.stubEnv('ATLAS_LOG_LEVEL', 'bogus-level');
        const { loadConfig } = await import('./config.js');
        expect(loadConfig().logLevel).toBe('info');
    });

    it('defaults nodeEnv to development when NODE_ENV is unset', async () => {
        vi.stubEnv('DATABASE_URL', 'postgres://user:pass@localhost:5432/db');
        delete process.env['NODE_ENV'];
        const { loadConfig } = await import('./config.js');
        expect(loadConfig().nodeEnv).toBe('development');
    });

    it('uses NODE_ENV when it is a recognized value', async () => {
        vi.stubEnv('DATABASE_URL', 'postgres://user:pass@localhost:5432/db');
        vi.stubEnv('NODE_ENV', 'production');
        const { loadConfig } = await import('./config.js');
        expect(loadConfig().nodeEnv).toBe('production');
    });

    it('falls back to development when NODE_ENV is not a recognized value', async () => {
        vi.stubEnv('DATABASE_URL', 'postgres://user:pass@localhost:5432/db');
        vi.stubEnv('NODE_ENV', 'staging');
        const { loadConfig } = await import('./config.js');
        expect(loadConfig().nodeEnv).toBe('development');
    });

    it('caches the config after the first call, ignoring subsequent env changes', async () => {
        vi.stubEnv('DATABASE_URL', 'postgres://user:pass@localhost:5432/db');
        const { loadConfig } = await import('./config.js');
        const first = loadConfig();
        vi.stubEnv('DATABASE_URL', 'postgres://someone-else@localhost:5432/other');
        const second = loadConfig();
        expect(second).toBe(first);
        expect(second.databaseUrl).toBe('postgres://user:pass@localhost:5432/db');
    });
});

describe('assertTrialConfig', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    const env = (o: Record<string, string>) => {
        const all: Record<string, string> = {
            ATLAS_TRIAL: 'true',
            ATLAS_AI_ENABLED: 'false',
            ATLAS_EXECUTION: 'local',
            ATLAS_PUBLIC_URL: 'http://localhost:8080',
            ...o,
        };
        for (const [k, v] of Object.entries(all)) vi.stubEnv(k, v);
    };

    it('a) passes for simulated + local + localhost', async () => {
        const { assertTrialConfig } = await import('./config.js');
        env({});
        expect(() => assertTrialConfig()).not.toThrow();
    });

    it('b) refuses real AI', async () => {
        const { assertTrialConfig, TRIAL_CONFIG_ERROR } = await import('./config.js');
        env({ ATLAS_AI_ENABLED: 'true' });
        expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR);
    });

    it('c) refuses runner execution', async () => {
        const { assertTrialConfig, TRIAL_CONFIG_ERROR } = await import('./config.js');
        env({ ATLAS_EXECUTION: 'runner' });
        expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR);
        env({ ATLAS_EXECUTION: '' });
        expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR);
    });

    it('accepts ATLAS_EXECUTION with stray case and whitespace', async () => {
        const { assertTrialConfig } = await import('./config.js');
        env({ ATLAS_EXECUTION: ' Local ' });
        expect(() => assertTrialConfig()).not.toThrow();
    });

    it('d) refuses a public hostname, and a missing URL', async () => {
        const { assertTrialConfig, TRIAL_CONFIG_ERROR } = await import('./config.js');
        env({ ATLAS_PUBLIC_URL: 'https://atlas.example.com' });
        expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR);
        env({ ATLAS_PUBLIC_URL: '' });
        expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR);
        env({ ATLAS_PUBLIC_URL: 'not a url' });
        expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR);
        env({ ATLAS_PUBLIC_URL: 'http://localhost.example.com' });
        expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR);
    });

    it('e) does nothing when ATLAS_TRIAL is not "true"', async () => {
        const { assertTrialConfig } = await import('./config.js');
        env({ ATLAS_TRIAL: 'false', ATLAS_AI_ENABLED: 'true', ATLAS_EXECUTION: 'runner' });
        expect(() => assertTrialConfig()).not.toThrow();
    });

    it('f) 127.0.0.1 is accepted', async () => {
        const { assertTrialConfig } = await import('./config.js');
        env({ ATLAS_PUBLIC_URL: 'http://127.0.0.1:9090' });
        expect(() => assertTrialConfig()).not.toThrow();
    });

    it('isTrial reads ATLAS_TRIAL', async () => {
        const { isTrial } = await import('./config.js');
        vi.stubEnv('ATLAS_TRIAL', 'true');
        expect(isTrial()).toBe(true);
        vi.stubEnv('ATLAS_TRIAL', '1');
        expect(isTrial()).toBe(false);
    });
});
