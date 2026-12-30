// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { SIMULATED_CAPS } from '../../tests/_fake-runner.js';
import { normalizeCapabilities } from './runner-capabilities.js';

describe('normalizeCapabilities', () => {
    it('is null for nothing usable', () => {
        for (const raw of [null, undefined, 'caps', 3, true]) expect(normalizeCapabilities(raw)).toBeNull();
    });

    it('a protocol-6 frame comes back as sent', () => {
        const caps = { ...SIMULATED_CAPS, tools: { java: '21', make: '' }, env_keys: ['FOO'], env_file: '/e', probed_at: '2026-11-12T00:00:00Z', git_identities: [] };
        expect(normalizeCapabilities(caps)).toEqual(caps);
    });

    it('a protocol-3 row: empty tools and env, gh login kept, the four AI CLI logins not checked', () => {
        const old = { claude: true, copilot: false, ollama: false, git: true, gh: true, versions: { claude: '2.0.1' }, logged_in: { gh: true }, simulated: false };
        expect(normalizeCapabilities(old)).toEqual({
            claude: true,
            copilot: false,
            ollama: false,
            codex: false,
            gemini: false,
            opencode: false,
            gh: true,
            glab: false,
            git: true,
            versions: { claude: '2.0.1' },
            logged_in: { gh: true, glab: null, claude: null, codex: null, copilot: null, gemini: null, opencode: null },
            simulated: false,
            arch: '',
            tools: {},
            env_keys: [],
            env_file: '',
            probed_at: '', git_identities: [],
        });
    });

    it('filters junk the runner sent', () => {
        const out = normalizeCapabilities({
            claude: 'yes',
            versions: ['x'],
            tools: { java: '21', bad: 3, n: null },
            env_keys: ['A', 1, null, 'B'],
            logged_in: { gh: 'true', claude: false },
            arch: 64,
            env_file: {},
            probed_at: 1,
        });
        expect(out).toMatchObject({ claude: false, versions: {}, tools: { java: '21' }, env_keys: ['A', 'B'], arch: '', env_file: '', probed_at: '', git_identities: [] });
        expect(out?.logged_in).toMatchObject({ gh: null, claude: false });
        expect(normalizeCapabilities({ tools: 'x', env_keys: 'A' })).toMatchObject({ tools: {}, env_keys: [] });
    });
});
