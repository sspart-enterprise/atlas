// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { RUNNER_CLOSE, RUNNER_PROBED_TOOLS, RUNNER_PROTOCOL_VERSION } from './index.js';

describe('runner protocol constants', () => {
    it('pins the protocol version and close codes both sides agree on', () => {
        // 4 → 5 for Gemini (W10 64404f24), 5 → 6 for the runner env and tool probe (W11 49da01be).
        expect(RUNNER_PROTOCOL_VERSION).toBe(8);
        expect(RUNNER_CLOSE).toEqual({ refused: 4400, replaced: 4409 });
    });

    it('probes the fixed nine toolchains in order (W11 Task 1)', () => {
        expect(RUNNER_PROBED_TOOLS).toEqual(['node', 'pnpm', 'npm', 'python3', 'java', 'go', 'dotnet', 'docker', 'make']);
    });
});
