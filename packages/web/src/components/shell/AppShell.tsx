// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState, type MouseEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SspartAppShell, type ShellNavGroup } from '@sspart/ui/shell';
import { SspartStack, SspartText } from '@sspart/ui/layout';
import type { SidenavCounts } from '../../api/types.js';
import { useCurrentUser, useLogout } from '../../hooks/useAuth.js';
import { useConfirmLeave } from '../../hooks/useDraftGuard.js';
import { useIsMobile } from '../../hooks/useIsMobile.js';
import { useSidenavCounts } from '../../hooks/useSidenavCounts.js';
import { iconFor } from '../../theme/icons.js';
import { prefetchRoute } from '../../utils/prefetchRoute.js';
import { AtlasLogo } from '../AtlasLogo.js';
import { HeaderMascot } from '../HeaderMascot.js';
import { Attribution } from '../Attribution.js';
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
            { key: 'settings', icon: 'settings', label: 'Preferences', path: '/settings' },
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
// Always the last row, below Admin for admins.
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
const MEMBER_GROUPS = withTail([ABOUT_NAV_ITEM]);
const ADMIN_GROUPS = withTail([ADMIN_NAV_ITEM, ABOUT_NAV_ITEM]);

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
                <SspartStack direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
                    <AtlasLogo size={22} />
                    <SspartText weight={600}>Atlas</SspartText>
                </SspartStack>
            }
            title={<Title />}
            nav={toShell(groups, useSidenavCounts())}
            {...(active ? { activeId: active } : {})}
            renderLink={(item, body) => (
                <a
                    data-testid={`nav-item-${item.id}`}
                    href={item.href}
                    aria-current={active === item.id ? 'page' : undefined}
                    onPointerEnter={() => prefetchRoute(item.id)}
                    onClick={(e: MouseEvent) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        go(item.href);
                    }}
                >
                    {body}
                </a>
            )}
            navFooter={<Attribution compact />}
            showThemeToggle={false}
            actions={
                <>
                    {/* NOTICE term 1: the credit is on every page, so the top bar takes over when the sidebar cannot show it. */}
                    {(isMobile || collapsed) && <Attribution compact />}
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
