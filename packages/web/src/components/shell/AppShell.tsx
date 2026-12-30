// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState, type MouseEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import { SspartTooltip } from '@sspart/ui/feedback';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartAppShell, type ShellNavGroup } from '@sspart/ui/shell';
import { SspartText } from '@sspart/ui/layout';
import type { SidenavCounts } from '../../api/types.js';
import { useCurrentUser, useLogout } from '../../hooks/useAuth.js';
import { useConfirmLeave } from '../../hooks/useDraftGuard.js';
import { useIsMobile } from '../../hooks/useIsMobile.js';
import { useSidenavCounts } from '../../hooks/useSidenavCounts.js';
import { COLOR } from '../../theme/colors.js';
import { iconFor } from '../../theme/icons.js';
import { prefetchRoute } from '../../utils/prefetchRoute.js';
import { AtlasLogo } from '../AtlasLogo.js';
import { HeaderMascot } from '../HeaderMascot.js';
import { HeaderStatus } from './HeaderStatus.js';
import { usePageTitle } from './PageTitleContext.js';

interface NavItem {
    key: string;
    icon: string;
    label: string;
    path: string;
    countKey?: keyof SidenavCounts;
    /** Its count is something waiting: a red badge, not a quiet figure. */
    unread?: boolean;
    /** Also in the phone's bottom bar. */
    bottom?: boolean;
}

interface NavGroup {
    group: string;
    items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
    {
        group: 'Workspace',
        items: [
            { key: 'dashboard', icon: 'dashboard', label: 'Dashboard', path: '/', bottom: true },
            {
                key: 'scratch-pad',
                icon: 'sticky_note_2',
                label: 'Scratch Pad',
                path: '/scratch-pad',
            },
            { key: 'chat', icon: 'assistant', label: 'Chat', path: '/chat' },
            {
                key: 'projects',
                icon: 'folder_open',
                label: 'Projects',
                path: '/projects',
                countKey: 'projects',
            },
            { key: 'tasks', icon: 'flag', label: 'Tasks', path: '/tasks', countKey: 'tasks', bottom: true },
            { key: 'queue', icon: 'schedule', label: 'Queue', path: '/queue', countKey: 'queue', bottom: true },
            { key: 'terminal', icon: 'terminal', label: 'Terminal', path: '/terminal' },
            {
                key: 'terminal-standalone',
                icon: 'folder_open',
                label: 'Standalone',
                path: '/terminal/standalone',
            },
            { key: 'search', icon: 'search', label: 'Search', path: '/search' },
            { key: 'analytics', icon: 'analytics', label: 'Analytics', path: '/analytics' },
        ],
    },
    {
        group: 'Agents',
        items: [
            {
                key: 'workflows',
                icon: 'account_tree',
                label: 'Workflows',
                path: '/workflows',
            },
            {
                key: 'agents',
                icon: 'smart_toy',
                label: 'Agents',
                path: '/agents',
                countKey: 'agents',
            },
            {
                key: 'marketplace',
                icon: 'storefront',
                label: 'Marketplace',
                path: '/agents/marketplace',
            },
            {
                key: 'mcp-tools',
                icon: 'build',
                label: 'MCP Tools',
                path: '/agents/mcp-tools',
            },
        ],
    },
    {
        group: 'Alerts & Admin',
        items: [
            {
                key: 'notifications',
                icon: 'notifications',
                label: 'Notifications',
                path: '/notifications',
                countKey: 'notifications',
                unread: true,
                bottom: true,
            },
            { key: 'reminders', icon: 'alarm', label: 'Reminders', path: '/reminders' },
            { key: 'runners', icon: 'dns', label: 'My runners', path: '/runners' },
            { key: 'guardrails', icon: 'shield', label: 'Guard-rails', path: '/guardrails' },
        ],
    },
];

// One row for every `/admin/*` page: org admins only; members never see it.
const ADMIN_NAV_ITEM: NavItem = {
    key: 'admin',
    icon: 'policy',
    label: 'Admin',
    path: '/admin',
};
const SETTINGS_NAV_ITEM: NavItem = {
    key: 'settings',
    icon: 'settings',
    label: 'Preferences',
    path: '/settings',
};
const ABOUT_NAV_ITEM: NavItem = {
    key: 'about',
    icon: 'help',
    label: 'Help & About',
    path: '/about',
};
const withTail = (tail: NavItem[]): NavGroup[] =>
    NAV_GROUPS.map((g) =>
        g.group === 'Alerts & Admin' ? { ...g, items: [...g.items, ...tail] } : g
    );
// The last rows, in this order.
const MEMBER_GROUPS = withTail([SETTINGS_NAV_ITEM, ABOUT_NAV_ITEM]);
const ADMIN_GROUPS = withTail([SETTINGS_NAV_ITEM, ADMIN_NAV_ITEM, ABOUT_NAV_ITEM]);

// These two sit at the foot of the open sidebar, beside the collapse button, where they never scroll away. The rail
// and the phone drawer have no such place, so there they are rows of the list.
const FOOT_ITEMS = [SETTINGS_NAV_ITEM, ABOUT_NAV_ITEM];
const withoutFoot = (groups: NavGroup[]): NavGroup[] =>
    groups.map((g) => ({ ...g, items: g.items.filter((i) => !FOOT_ITEMS.includes(i)) }));

const FOOT_LINK_SX = {
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    height: 36,
    borderRadius: 1,
    typography: 'body2',
    color: COLOR.text.secondary,
    textDecoration: 'none',
    '&:hover': { color: COLOR.text.primary, background: COLOR.neutral.bg },
    '&[aria-current]': { color: COLOR.brand.text, background: COLOR.brand.bg },
    '&:focus-visible': { outline: `2px solid ${COLOR.brand.mark}`, outlineOffset: -2 },
} as const;

// Per browser, like the theme mode: a layout convenience, not an account setting.
const COLLAPSED_KEY = 'atlas.sidenavCollapsed';

function readCollapsed(): boolean {
    try {
        return window.localStorage.getItem(COLLAPSED_KEY) === '1';
    } catch {
        return false;
    }
}

function activeKey(path: string, groups: NavGroup[]): string | undefined {
    // A sub-task has no row of its own: it lives under its Task.
    if (path.startsWith('/sub-tasks/')) return 'tasks';
    // The longest match wins. An unknown path (the 404 page) lights nothing.
    return groups
        .flatMap((g) => g.items)
        .filter((i) => path === i.path || (i.path !== '/' && path.startsWith(`${i.path}/`)))
        .sort((a, b) => b.path.length - a.path.length)[0]?.key;
}

const toShell = (groups: NavGroup[], counts: SidenavCounts): ShellNavGroup[] =>
    groups.map((g) => ({
        group: g.group,
        items: g.items.map((i) => {
            const n = i.countKey && counts[i.countKey];
            return {
                id: i.key,
                label: i.label,
                href: i.path,
                icon: iconFor(i.icon),
                bottom: !!i.bottom,
                ...(n !== undefined && (i.unread ? n > 0 && { badge: n } : { count: n })),
            };
        }),
    }));

function Title() {
    const page = usePageTitle();
    return (
        <>
            <SspartText variant="h6" truncate as="p">
                {page?.title ?? 'Atlas'}
            </SspartText>
            {page?.subtitle && (
                <SspartText variant="caption" tone="secondary" truncate as="div">
                    {page.subtitle}
                </SspartText>
            )}
        </>
    );
}

export function AppShell({
    onShortcutsOpen,
    children,
}: {
    onShortcutsOpen: () => void;
    children: ReactNode;
}) {
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const confirmLeave = useConfirmLeave();
    const logout = useLogout();
    const user = useCurrentUser();
    const isMobile = useIsMobile();
    const page = usePageTitle();
    const [collapsed, setCollapsed] = useState(readCollapsed);
    const groups = user?.org_role === 'admin' ? ADMIN_GROUPS : MEMBER_GROUPS;
    const active = activeKey(pathname, groups);
    const go = (path: string) => confirmLeave(() => navigate(path));
    const footed = !isMobile && !collapsed;
    const linkProps = (id: string, href: string) => ({
        'data-testid': `nav-item-${id}`,
        href,
        'aria-current': active === id ? ('page' as const) : undefined,
        onPointerEnter: () => prefetchRoute(id),
        onClick: (e: MouseEvent) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            go(href);
        },
    });

    return (
        <SspartAppShell
            fill
            flush
            collapsible
            collapsed={collapsed}
            onCollapsedChange={(next) => {
                try {
                    window.localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
                } catch {
                    // Private mode: the toggle still works for this visit.
                }
                setCollapsed(next);
            }}
            brand={
                <Box
                    // Plain in the phone drawer: the library would leave the drawer open, and Dashboard is the row below.
                    {...(!isMobile && {
                        component: 'a',
                        ...linkProps('dashboard', '/'),
                        'data-testid': 'brand-home',
                        'aria-label': 'Atlas home',
                        'aria-current': undefined,
                    })}
                    sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 1.25,
                        borderRadius: 1,
                        color: 'inherit',
                        textDecoration: 'none',
                        '&:focus-visible': { outline: `2px solid ${COLOR.brand.mark}`, outlineOffset: 4 },
                    }}
                >
                    <AtlasLogo size={22} />
                    <SspartText weight={600}>Atlas</SspartText>
                </Box>
            }
            title={
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, minWidth: 0 }}>
                    <Box
                        component="a"
                        {...linkProps('dashboard', '/')}
                        data-testid="brand-home"
                        aria-label="Atlas home"
                        aria-current={undefined}
                        sx={{
                            display: 'grid',
                            placeItems: 'center',
                            flexShrink: 0,
                            minHeight: 44,
                            borderRadius: 1,
                            '&:focus-visible': { outline: `2px solid ${COLOR.brand.mark}` },
                        }}
                    >
                        <AtlasLogo size={24} />
                    </Box>
                    <Box sx={{ minWidth: 0 }}>
                        <Title />
                    </Box>
                </Box>
            }
            nav={toShell(footed ? withoutFoot(groups) : groups, useSidenavCounts())}
            {...(active ? { activeId: active } : {})}
            renderLink={(item, body) => <a {...linkProps(item.id, item.href)}>{body}</a>}
            {...(footed && {
                navFooter: (
                    <Box component="nav" aria-label="Preferences and help" sx={{ display: 'flex', gap: 0.5, ml: -1 }}>
                        <Box component="a" {...linkProps('settings', '/settings')} sx={{ ...FOOT_LINK_SX, flex: 1, px: 1 }}>
                            <SspartIcon name={iconFor('settings')} size={18} />
                            Preferences
                        </Box>
                        <SspartTooltip title="Help & About">
                            <Box
                                component="a"
                                {...linkProps('about', '/about')}
                                aria-label="Help & About"
                                sx={{ ...FOOT_LINK_SX, width: 36, justifyContent: 'center' }}
                            >
                                <SspartIcon name={iconFor('help')} size={18} />
                            </Box>
                        </SspartTooltip>
                    </Box>
                ),
            })}
            showThemeToggle={false}
            actions={
                <>
                    {isMobile ? (
                        <>
                            <HeaderMascot size={32} />
                            {page?.trailing}
                        </>
                    ) : (
                        <HeaderStatus onShortcutsOpen={onShortcutsOpen} />
                    )}
                </>
            }
            {...(user ? { user: { name: user.display_name } } : {})}
            userMenu={[
                { label: 'Preferences', icon: 'settings', onClick: () => go('/settings') },
                {
                    label: 'Sign out',
                    icon: 'logout',
                    onClick: () =>
                        logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) }),
                },
            ]}
        >
            {children}
        </SspartAppShell>
    );
}
