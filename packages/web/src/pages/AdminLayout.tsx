import { Suspense } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import Box from '@mui/material/Box';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import { BrandedFallback } from '../components/BrandedFallback.js';
import { PAGE_TABS_SX, PageHeader, SectionHeaderContext } from '../components/PageHeader.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';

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
    { key: 'admin-license', icon: 'key', label: 'License', path: '/admin/license' },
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
            ?.path ?? false;

    return (
        <Box>
            <Box sx={{ px: { xs: 3, md: 8 }, pt: 4 }}>
                <PageHeader
                    icon="policy"
                    title="Admin"
                    subtitle="Organisation-wide settings. Changes are audited."
                />
                <Box sx={{ borderBottom: `1px solid ${ATLAS_PALETTE.slate10}` }}>
                    <Tabs
                        value={active}
                        variant="scrollable"
                        scrollButtons={false}
                        aria-label="Admin sections"
                        sx={PAGE_TABS_SX}
                    >
                        {ADMIN_NAV_ITEMS.map((item) => (
                            <Tab
                                key={item.key}
                                value={item.path}
                                label={item.label}
                                component={Link}
                                to={item.path}
                                iconPosition="start"
                                icon={
                                    <Box
                                        component="span"
                                        className="material-symbols-rounded"
                                        aria-hidden="true"
                                        sx={{ fontSize: 18, lineHeight: 1 }}
                                    >
                                        {item.icon}
                                    </Box>
                                }
                            />
                        ))}
                    </Tabs>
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
