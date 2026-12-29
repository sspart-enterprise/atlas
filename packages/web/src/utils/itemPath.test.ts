// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { agentRunPath, itemPath } from './itemPath.js';

describe('itemPath', () => {
    it('routes tasks and sub-tasks', () => {
        expect(itemPath('task', 't1')).toBe('/tasks/t1');
        expect(itemPath('sub_task', 's1')).toBe('/sub-tasks/s1');
    });
});

describe('agentRunPath', () => {
    it('uses the agent id when the agent still exists', () => {
        expect(agentRunPath('a1', 'r1')).toBe('/agents/a1/runs/r1');
    });
    it('keeps a routable segment for a run whose agent was deleted', () => {
        expect(agentRunPath('', 'r1')).toBe('/agents/-/runs/r1');
    });
});
