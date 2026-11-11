import { Suspense } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import Box from '@mui/material/Box';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import { BrandedFallback } from '../components/BrandedFallback.js';
import { useIsMobile } from '../hooks/useIsMobile.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';

// Here, not in the sidenav, so the list loads with the hub and stays out of the startup bundle.
const ADMIN_NAV_ITEMS = [
    { key: 'admin-org', icon: 'enterprise', label: 'Org settings', path: '/admin/org' },
    { key: 'admin-users', icon: 'group', label: 'Users', path: '/admin/users' },
    { key: 'admin-teams', icon: 'category', label: 'Teams', path: '/admin/teams' },
    { key: 'admin-sso', icon: 'security', label: 'SSO', path: '/admin/sso' },
    { key: 'admin-email', icon: 'email', label: 'Email', path: '/admin/email' },
    { key: 'admin-runners', icon: 'dns', label: 'Runners', path: '/admin/runners' },
    { key: 'admin-budgets', icon: 'target', label: 'Budgets', path: '/admin/budgets' },
    { key: 'admin-credentials', icon: 'password', label: 'Service credentials', path: '/admin/credentials' },
    { key: 'admin-secrets', icon: 'token', label: 'Shared secrets', path: '/admin/secrets' },
    { key: 'admin-models', icon: 'memory', label: 'Model registry', path: '/admin/models' },
    { key: 'admin-audit', icon: 'history', label: 'Audit log', path: '/admin/audit' },
    { key: 'admin-license', icon: 'key', label: 'License', path: '/admin/license' },
];

/**
 * The Admin hub: one sidenav entry, the sections listed beside the page
 * (a scrollable tab row above it on phones). Each section is its own route
 * and page, rendered unchanged in the outlet.
 */
export function AdminLayout() {
    const { pathname } = useLocation();
    const isMobile = useIsMobile();
    const active =
        ADMIN_NAV_ITEMS.find((i) => pathname === i.path || pathname.startsWith(`${i.path}/`))?.path ?? false;

    return (
        <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, minHeight: '100%' }}>
            <Tabs
                value={active}
                orientation={isMobile ? 'horizontal' : 'vertical'}
                variant="scrollable"
                scrollButtons={false}
                aria-label="Admin sections"
                sx={{
                    flexShrink: 0,
                    width: { md: 220 },
                    minHeight: 44,
                    pt: { md: 4 },
                    px: { xs: 3, md: 0 },
                    borderBottom: { xs: `1px solid ${ATLAS_PALETTE.slate10}`, md: 'none' },
                    borderRight: { md: `1px solid ${ATLAS_PALETTE.slate10}` },
                    '& .MuiTabs-indicator': { backgroundColor: ATLAS_PALETTE.brandBlue },
                    '& .MuiTab-root': {
                        minHeight: 40,
                        fontSize: 13,
                        textTransform: 'none',
                        fontWeight: 500,
                        color: ATLAS_PALETTE.slate60,
                        justifyContent: 'flex-start',
                        px: { md: 4 },
                        '&.Mui-selected': { color: ATLAS_PALETTE.slate, fontWeight: 600 },
                    },
                    '& .MuiTab-iconWrapper': { mb: '0 !important', mr: 2 },
                }}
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
            <Box sx={{ flex: 1, minWidth: 0 }}>
                {/* Keeps the section list on screen while a section's chunk loads. */}
                <Suspense fallback={<BrandedFallback />}>
                    <Outlet />
                </Suspense>
            </Box>
        </Box>
    );
}
