// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { ALL_TOOL_REGISTRATIONS } from './registrations.js';

// ADR 0051 — one tool per action; every tool says who may reach it and how risky it is.
describe('ALL_TOOL_REGISTRATIONS', () => {
    it('has unique snake_case names', () => {
        const names = ALL_TOOL_REGISTRATIONS.map((t) => t.name);
        expect(new Set(names).size).toBe(names.length);
        for (const n of names) expect(n).toMatch(/^[a-z][a-z0-9_]*$/);
    });

    it('labels every tool with a known group, audience and risk', () => {
        for (const t of ALL_TOOL_REGISTRATIONS) {
            expect(['SEARCH', 'AGENTS', 'ITEMS', 'PROJECTS', 'REMINDERS', 'NOTIFICATIONS', 'WORKFLOWS']).toContain(t.group_name);
            expect(['all', 'assistant']).toContain(t.audience);
            expect(['read', 'write', 'destructive']).toContain(t.risk);
        }
    });

    it('marks every delete as destructive', () => {
        for (const t of ALL_TOOL_REGISTRATIONS.filter((r) => r.name.startsWith('delete_') || r.name.startsWith('prune_'))) {
            expect(t.risk, t.name).toBe('destructive');
        }
    });

    it('asks before writes that change agents or workflows, or speak for the person', () => {
        const confirmed = ALL_TOOL_REGISTRATIONS.filter((t) => t.confirm).map((t) => t.name).sort();
        expect(confirmed).toEqual([
            'create_agent',
            'create_workflow',
            'create_workflow_from_template',
            'install_marketplace_agent',
            'send_external_notification',
            'set_agent_checklists',
            'set_item_workflow',
            'update_agent',
            'update_agent_memory',
            'update_workflow',
        ]);
        for (const t of ALL_TOOL_REGISTRATIONS.filter((r) => r.confirm)) expect(t.risk, t.name).toBe('write');
    });

    it('keeps agent and workflow management away from agents in runs', () => {
        const forAgents = ALL_TOOL_REGISTRATIONS.filter((t) => t.audience === 'all').map((t) => t.name);
        for (const n of ['create_agent', 'update_agent', 'delete_agent', 'install_marketplace_agent', 'create_workflow', 'update_workflow', 'start_workflow_run']) {
            expect(forAgents).not.toContain(n);
        }
        // Core tools are registered on every agent's MCP connection, so they must be agent-safe.
        for (const t of ALL_TOOL_REGISTRATIONS.filter((r) => r.core)) expect(t.audience, t.name).toBe('all');
    });
});
