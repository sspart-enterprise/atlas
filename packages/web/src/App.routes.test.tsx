// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
/**
 * Every route in App.tsx resolves to the page it names. Each page module is
 * stubbed so this exercises the route table and its lazy loaders (a wrong
 * export name in `lazyNamed(..., 'X')` renders nothing), not the pages.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from './test-setup.js';
import { makeUser } from './test-utils/factories.js';
import { defaultHandlers } from './test-utils/mock-handlers.js';
import { AtlasTheme } from './theme/AtlasTheme.js';
import { App, queryClient } from './App.js';

const { stub } = vi.hoisted(() => ({
    // A component may return a string: no JSX needed before imports resolve.
    stub: (name: string) => ({
        [name]: (props: { scope?: string; section?: string }) => {
            const variant = props.scope ?? props.section;
            return `page:${name}${variant ? `:${variant}` : ''}`;
        },
    }),
}));

vi.mock('./pages/Dashboard.js', () => stub('Dashboard'));
vi.mock('./pages/ScratchPad.js', () => stub('ScratchPad'));
vi.mock('./pages/Setup.js', () => stub('Setup'));
vi.mock('./pages/Login.js', () => stub('Login'));
vi.mock('./pages/AdminSso.js', () => stub('AdminSso'));
vi.mock('./pages/AdminEmail.js', () => stub('AdminEmail'));
vi.mock('./pages/AdminOrg.js', () => stub('AdminOrg'));
vi.mock('./pages/AdminUsers.js', () => stub('AdminUsers'));
vi.mock('./pages/AdminTeams.js', () => stub('AdminTeams'));
vi.mock('./pages/AdminAudit.js', () => stub('AdminAudit'));
vi.mock('./pages/AdminSettings.js', () => stub('AdminSettings'));
vi.mock('./pages/AdminOAuthApps.js', () => stub('AdminOAuthApps'));
vi.mock('./pages/AdminConfigRepo.js', () => stub('AdminConfigRepo'));
vi.mock('./pages/AdminAssistant.js', () => stub('AdminAssistant'));
vi.mock('./pages/AdminBudgets.js', () => stub('AdminBudgets'));
vi.mock('./pages/RunnerDetail.js', () => stub('RunnerDetail'));
vi.mock('./pages/About.js', () => stub('About'));
vi.mock('./pages/Runners.js', () => stub('Runners'));
vi.mock('./pages/RunnerConnect.js', () => stub('RunnerConnect'));
vi.mock('./pages/Projects.js', () => stub('Projects'));
vi.mock('./pages/ProjectDetail.js', () => stub('ProjectDetail'));
vi.mock('./pages/Tasks.js', () => stub('Tasks'));
vi.mock('./pages/TaskDetail.js', () => stub('TaskDetail'));
vi.mock('./pages/TaskNew.js', () => stub('TaskNew'));
vi.mock('./pages/ProjectGuardrails.js', () => stub('ProjectGuardrails'));
vi.mock('./pages/SubTaskDetail.js', () => stub('SubTaskDetail'));
vi.mock('./pages/Queue.js', () => stub('Queue'));
vi.mock('./pages/Search.js', () => stub('Search'));
vi.mock('./pages/NotFound.js', () => stub('NotFound'));
vi.mock('./pages/Terminal.js', () => stub('Terminal'));
vi.mock('./pages/TerminalSession.js', () => stub('TerminalSession'));
vi.mock('./pages/TerminalLayout.js', () => stub('TerminalLayout'));
vi.mock('./pages/TerminalHistory.js', () => stub('TerminalHistory'));
vi.mock('./pages/TerminalStandalone.js', () => stub('TerminalStandalone'));
vi.mock('./pages/Agents.js', () => stub('Agents'));
vi.mock('./pages/AgentDetail.js', () => stub('AgentDetail'));
vi.mock('./pages/Marketplace.js', () => stub('Marketplace'));
vi.mock('./pages/MarketplaceAgentDetail.js', () => stub('MarketplaceAgentDetail'));
vi.mock('./pages/MarketplaceWorkflowDetail.js', () => stub('MarketplaceWorkflowDetail'));
vi.mock('./pages/AgentRunDetail.js', () => stub('AgentRunDetail'));
vi.mock('./pages/Workflows.js', () => stub('Workflows'));
vi.mock('./pages/workflows/WorkflowBuilder.js', () => stub('WorkflowBuilder'));
vi.mock('./pages/workflows/WorkflowRunDetail.js', () => stub('WorkflowRunDetail'));
vi.mock('./pages/McpTools.js', () => stub('McpTools'));
vi.mock('./pages/FleetPerformance.js', () => stub('FleetPerformance'));
vi.mock('./pages/Guardrails.js', () => stub('Guardrails'));
vi.mock('./pages/Notifications.js', () => stub('Notifications'));
vi.mock('./pages/Reminders.js', () => stub('Reminders'));
vi.mock('./pages/Settings.js', () => stub('Settings'));
vi.mock('./pages/Credentials.js', () => stub('Credentials'));
vi.mock('./pages/Analytics.js', () => stub('Analytics'));
vi.mock('./pages/AnalyticsProject.js', () => stub('AnalyticsProject'));
vi.mock('./pages/AnalyticsTask.js', () => stub('AnalyticsTask'));

function go(path: string) {
    act(() => {
        window.history.pushState({}, '', path);
        window.dispatchEvent(new PopStateEvent('popstate'));
    });
}

describe('App routes', () => {
    beforeEach(() => {
        queryClient.clear();
        window.history.pushState({}, '', '/');
        server.use(...defaultHandlers);
    });

    it('renders every signed-in route inside the shell', async () => {
        render(
            <AtlasTheme>
                <App />
            </AtlasTheme>
        );
        expect(await screen.findByText('page:Dashboard')).toBeInTheDocument();
        const routes: Array<[string, string]> = [
        ['/', 'Dashboard'],
        ['/scratch-pad', 'ScratchPad'],
        ['/projects', 'Projects'],
        ['/projects/p1', 'ProjectDetail'],
        ['/tasks', 'Tasks'],
        ['/tasks/new', 'TaskNew'],
        ['/tasks/t1', 'TaskDetail'],
        ['/sub-tasks/s1', 'SubTaskDetail'],
        ['/projects/p1/guard-rails', 'ProjectGuardrails'],
        ['/projects/p1/guardrails', 'ProjectGuardrails'],
        ['/queue', 'Queue'],
        ['/search', 'Search'],
        ['/terminal', 'Terminal'],
        ['/terminal/standalone', 'TerminalStandalone'],
        ['/terminal/layout', 'TerminalLayout'],
        ['/terminal/x1/history', 'TerminalHistory'],
        ['/terminal/x1', 'TerminalSession'],
        ['/workflows', 'Workflows'],
        ['/workflows/w1', 'WorkflowBuilder'],
        ['/workflows/w1/runs/r1', 'WorkflowRunDetail'],
        ['/agents', 'Agents'],
        ['/agents/mcp-tools', 'McpTools'],
        ['/agents/performance', 'FleetPerformance'],
        ['/agents/marketplace', 'Marketplace'],
        ['/agents/marketplace/a1', 'MarketplaceAgentDetail'],
        ['/agents/marketplace/workflows/delivery', 'MarketplaceWorkflowDetail'],
        ['/agents/marketplace/workflows/published/pub1', 'MarketplaceWorkflowDetail'],
        ['/agents/a1', 'AgentDetail'],
        ['/agents/a1/runs/r1', 'AgentRunDetail'],
        ['/notifications', 'Notifications'],
        ['/reminders', 'Reminders'],
        ['/guardrails', 'Guardrails'],
        ['/settings', 'Settings'],
        // Credentials became Admin → Service credentials; the old path redirects.
        ['/settings/credentials', 'Credentials'],
        ['/admin/credentials', 'Credentials'],
        ['/admin/secrets', 'AdminSettings:secrets'],
        ['/admin/models', 'AdminSettings:models'],
        // Jira became personal: the old Admin page goes to Settings → Jira.
        ['/admin/jira', 'Settings'],
        ['/admin/sso', 'AdminSso'],
        ['/admin/email', 'AdminEmail'],
        ['/admin/org', 'AdminOrg'],
        ['/admin/users', 'AdminUsers'],
        ['/admin/teams', 'AdminTeams'],
        ['/admin/oauth-apps', 'AdminOAuthApps'],
        ['/admin/config-repo', 'AdminConfigRepo'],
        ['/admin/assistant', 'AdminAssistant'],
        ['/admin/budgets', 'AdminBudgets'],
        ['/runners', 'Runners'],
        ['/runners/connect', 'RunnerConnect'],
        ['/runners/r1', 'RunnerDetail'],
        ['/admin/runners', 'Runners:all'],
        ['/admin/audit', 'AdminAudit'],
        // The Admin hub opens on Org settings.
        ['/admin', 'AdminOrg'],
        ['/about', 'About'],
        ['/analytics', 'Analytics'],
        ['/analytics/project/p1', 'AnalyticsProject'],
        ['/analytics/task/t1', 'AnalyticsTask'],
        ['/no-such-page', 'NotFound'],
        ];
        for (const [path, page] of routes) {
            go(path);
            expect(await screen.findByText(`page:${page}`), path).toBeInTheDocument();
            if (path === '/settings/credentials') expect(window.location.pathname).toBe('/admin/credentials');
            if (path === '/admin/jira') expect(window.location.search).toBe('?tab=jira');
            if (path === '/admin') expect(window.location.pathname).toBe('/admin/org');
        }
        // Every admin page sits in the hub, beside its section list.
        go('/admin/teams');
        expect(await screen.findByRole('tab', { name: 'Teams', selected: true })).toBeInTheDocument();
    });

    it('keeps the Admin tabs, and the focus on them, from one section to the next', async () => {
        render(
            <AtlasTheme>
                <App />
            </AtlasTheme>
        );
        expect(await screen.findByText('page:Dashboard')).toBeInTheDocument();
        go('/admin/org');
        const users = await screen.findByRole('tab', { name: 'Users' });
        act(() => users.focus());
        go('/admin/users');
        await waitFor(() => expect(users).toHaveAttribute('aria-selected', 'true'));
        expect(users).toHaveFocus();
    });

    it('gives an org member Not found on every Admin route, before the page mounts', async () => {
        server.use(http.get('http://localhost:3000/api/auth/me', () => HttpResponse.json(makeUser({ org_role: 'member' }))));
        render(
            <AtlasTheme>
                <App />
            </AtlasTheme>
        );
        expect(await screen.findByText('page:Dashboard')).toBeInTheDocument();
        for (const path of [
            '/admin',
            '/admin/org',
            '/admin/users',
            '/admin/teams',
            '/admin/sso',
            '/admin/email',
            '/admin/runners',
            '/admin/credentials',
            '/admin/secrets',
            '/admin/models',
            '/admin/audit',
            '/admin/oauth-apps',
            '/admin/config-repo',
            '/admin/assistant',
            '/admin/budgets',
        ]) {
            go(path);
            expect(await screen.findByText('page:NotFound'), path).toBeInTheDocument();
            expect(screen.queryByText(/^page:(Admin|Credentials|Runners)/), path).toBeNull();
            expect(screen.queryByRole('tab', { name: 'Org settings' }), path).toBeNull();
        }
        go('/about');
        expect(await screen.findByText('page:About')).toBeInTheDocument();
        // Personal pages stay open to members.
        go('/runners');
        expect(await screen.findByText('page:Runners')).toBeInTheDocument();
    });

    it.each([
        ['/setup', 'Setup'],
        ['/login', 'Login'],
    ])('renders %s outside the shell', async (path, page) => {
        window.history.pushState({}, '', path);
        render(
            <AtlasTheme>
                <App />
            </AtlasTheme>
        );
        expect(await screen.findByText(`page:${page}`)).toBeInTheDocument();
        expect(screen.queryByRole('main')).not.toBeInTheDocument();
    });
});
