// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Box from '@mui/material/Box';
import { BrandedFallback } from '../components/BrandedFallback.js';
import { PageHeader, SectionHeaderContext } from '../components/PageHeader.js';
import { COLOR } from '../theme/colors.js';

import { iconFor } from '../theme/icons.js';

import { RouterLink } from '../components/RouterLink.js';
import { SspartTabs } from '@sspart/ui/layout';

// Here, not in the sidenav, so the list loads with the hub and stays out of the startup bundle.
const ADMIN_NAV_ITEMS = [
    { key: 'admin-org', icon: 'enterprise', label: 'Org settings', path: '/admin/org' },
    { key: 'admin-users', icon: 'group', label: 'Users', path: '/admin/users' },
    { key: 'admin-teams', icon: 'category', label: 'Teams', path: '/admin/teams' },
    { key: 'admin-sso', icon: 'security', label: 'SSO', path: '/admin/sso' },
    { key: 'admin-email', icon: 'email', label: 'Email', path: '/admin/email' },
    { key: 'admin-oauth-apps', icon: 'link', label: 'OAuth apps', path: '/admin/oauth-apps' },
    { key: 'admin-config-repo', icon: 'sync', label: 'Config repo', path: '/admin/config-repo' },
    { key: 'admin-assistant', icon: 'assistant', label: 'AI Assistant', path: '/admin/assistant' },
    { key: 'admin-runners', icon: 'dns', label: 'Runners', path: '/admin/runners' },
    { key: 'admin-budgets', icon: 'target', label: 'Budgets', path: '/admin/budgets' },
    {
        key: 'admin-credentials',
        icon: 'password',
        label: 'Service credentials',
        path: '/admin/credentials',
    },
    { key: 'admin-secrets', icon: 'token', label: 'Shared secrets', path: '/admin/secrets' },
    { key: 'admin-models', icon: 'memory', label: 'Model registry', path: '/admin/models' },
    { key: 'admin-audit', icon: 'history', label: 'Audit log', path: '/admin/audit' },
];

/**
 * The Admin hub, laid out like Preferences: the page header, a scrollable tab
 * row of sections under it, then the section. Each section is its own route
 * and page, its header one size down under the hub's.
 */
export function AdminLayout() {
    const { pathname } = useLocation();
    const active =
        ADMIN_NAV_ITEMS.find((i) => pathname === i.path || pathname.startsWith(`${i.path}/`))
            ?.path ?? null;

    return (
        <Box>
            <Box sx={{ px: { xs: 1.5, md: 4 }, pt: 2 }}>
                <PageHeader
                    icon="policy"
                    title="Admin"
                    subtitle="Organisation-wide settings. Changes are audited."
                />
                <Box sx={{ borderBottom: `1px solid ${COLOR.border.base}` }}>
                    <SspartTabs
                        label='Admin sections'
                        value={active}
                        LinkComponent={RouterLink}
                        tabs={ADMIN_NAV_ITEMS.map(item => ({
                            value: item.path,
                            label: item.label,
                            icon: iconFor(item.icon),
                            href: item.path
                        }))} />
                </Box>
            </Box>
            <SectionHeaderContext.Provider value={true}>
                {/* Keeps the section list on screen while a section's chunk loads. */}
                <Suspense fallback={<BrandedFallback />}>
                    <Outlet />
                </Suspense>
            </SectionHeaderContext.Provider>
        </Box>
    );
}
