import { useState, type MouseEvent } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import Divider from '@mui/material/Divider';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import { useSidenavCounts } from '../hooks/useSidenavCounts.js';
import { prefetchRoute } from '../utils/prefetchRoute.js';
import { useConfirmLeave } from '../hooks/useDraftGuard.js';
import type { SidenavCounts } from '../api/types.js';
import { UserMenu } from './UserMenu.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { AtlasLogo } from './AtlasLogo.js';

interface NavItem {
    key: string;
    icon: string;
    label: string;
    path: string;
    countKey?: keyof SidenavCounts;
    unreadKey?: keyof SidenavCounts;
}

interface NavGroup {
    group: string;
    items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
    {
        group: 'Workspace',
        items: [
            { key: 'dashboard', icon: 'dashboard', label: 'Dashboard', path: '/' },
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
            { key: 'tasks', icon: 'flag', label: 'Tasks', path: '/tasks', countKey: 'tasks' },
            { key: 'queue', icon: 'schedule', label: 'Queue', path: '/queue', countKey: 'queue' },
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
                unreadKey: 'notifications',
            },
            { key: 'reminders', icon: 'alarm', label: 'Reminders', path: '/reminders' },
            { key: 'runners', icon: 'dns', label: 'My runners', path: '/runners' },
            { key: 'guardrails', icon: 'shield', label: 'Guard-rails', path: '/guardrails' },
            { key: 'settings', icon: 'settings', label: 'Preferences', path: '/settings' },
        ],
    },
];

// One row for every `/admin/*` page: org admins only; members never see it.
export const ADMIN_NAV_ITEM: NavItem = {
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

interface SidenavProps {
    onNavigate?: () => void;
}

// Per browser, like the theme mode: a layout convenience, not an account setting.
const COLLAPSED_KEY = 'atlas.sidenavCollapsed';
const EXPANDED_WIDTH = 240;
const COLLAPSED_WIDTH = 64;

function readCollapsed(): boolean {
    try {
        return window.localStorage.getItem(COLLAPSED_KEY) === '1';
    } catch {
        return false;
    }
}

export function Sidenav({ onNavigate }: SidenavProps = {}) {
    const navigate = useNavigate();
    const location = useLocation();
    const counts = useSidenavCounts();
    const confirmLeave = useConfirmLeave();
    const isAdmin = useCurrentUser()?.org_role === 'admin';
    const groups = isAdmin ? ADMIN_GROUPS : MEMBER_GROUPS;
    const [collapsed, setCollapsed] = useState(readCollapsed);
    const toggleCollapsed = () => {
        const next = !collapsed;
        try {
            window.localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
        } catch {
            // Private mode: the toggle still works for this visit.
        }
        setCollapsed(next);
    };
    const width = collapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH;

    const go = (path: string) =>
        confirmLeave(() => {
            navigate(path);
            onNavigate?.();
        });

    const activeKey = (() => {
        const path = location.pathname;
        if (path === '/') return 'dashboard';
        // `/sub-tasks/:id` is the one in-shell route with no nav row of its own
        // — a sub-task lives under its Task, and its breadcrumb already reads
        // Tasks / ATL-1 / ATL-2. Without this it fell through to the
        // `?? 'dashboard'` default below and lit Dashboard while the Owner was
        // three levels inside Tasks.
        if (path === '/sub-tasks' || path.startsWith('/sub-tasks/')) return 'tasks';
        let bestKey: string | null = null;
        let bestLen = -1;
        for (const group of groups) {
            for (const item of group.items) {
                if (item.path === '/') continue;
                const matches = path === item.path || path.startsWith(item.path + '/');
                if (matches && item.path.length > bestLen) {
                    bestKey = item.key;
                    bestLen = item.path.length;
                }
            }
        }
        // No row for an unknown path (the 404 page): lighting Dashboard there
        // read as "this is the Dashboard".
        return bestKey;
    })();

    return (
        <Box
            component="aside"
            sx={{
                width,
                minWidth: width,
                transition: 'width 150ms ease, min-width 150ms ease',
                height: '100vh',
                background: ATLAS_PALETTE.sideBg,
                display: 'flex',
                flexDirection: 'column',
                borderRight: `1px solid ${ATLAS_PALETTE.sideBorder}`,
                overflow: 'hidden',
                flexShrink: 0,
            }}
        >
            {/* Brand */}
            <Box
                sx={{
                    height: 56,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: collapsed ? 'center' : 'flex-start',
                    gap: '10px',
                    px: collapsed ? 0 : 4,
                    borderBottom: `1px solid ${ATLAS_PALETTE.sideBorder}`,
                    flexShrink: 0,
                }}
            >
                <Box
                    sx={{
                        width: 28,
                        height: 28,
                        borderRadius: '8px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        overflow: 'hidden',
                    }}
                >
                    <Box data-testid="sidenav-logo" sx={{ display: 'contents' }}>
                        <AtlasLogo size={22} />
                    </Box>
                </Box>
                {!collapsed && (
                    <Typography
                        sx={{
                            fontSize: 14,
                            fontWeight: 600,
                            color: ATLAS_PALETTE.sideTextStrong,
                            letterSpacing: '-0.01em',
                        }}
                    >
                        Atlas
                    </Typography>
                )}
            </Box>

            {/* Nav Groups */}
            <Box sx={{ flex: 1, overflow: 'auto', py: 2 }}>
                {groups.map((group, groupIndex) => (
                    <Box key={group.group} sx={{ px: collapsed ? 2 : 3, mb: 1 }}>
                        {collapsed ? (
                            groupIndex > 0 && (
                                <Divider sx={{ borderColor: ATLAS_PALETTE.sideBorder, my: 2 }} />
                            )
                        ) : (
                            <Typography
                                sx={{
                                    fontSize: 11,
                                    fontWeight: 500,
                                    letterSpacing: '0.06em',
                                    textTransform: 'uppercase',
                                    color: ATLAS_PALETTE.sideMuted,
                                    py: 3,
                                    px: 2,
                                    display: 'block',
                                }}
                            >
                                {group.group}
                            </Typography>
                        )}

                        {group.items.map((item) => {
                            const isActive = activeKey === item.key;
                            const count =
                                item.countKey !== undefined ? counts[item.countKey] : undefined;
                            return (
                                <Tooltip
                                    key={item.key}
                                    title={collapsed ? item.label : ''}
                                    placement="right"
                                >
                                    <Box
                                        data-testid={`nav-item-${item.key}`}
                                        // The active row was signalled only by colour and a
                                        // decorative accent bar, so a screen reader had no way to
                                        // announce which section the Owner is in.
                                        aria-current={isActive ? 'page' : undefined}
                                        // A real link: Tab reaches it, Enter follows it, and a
                                        // modified click opens a new tab. A bare Box with onClick
                                        // was unreachable from the keyboard.
                                        component="a"
                                        href={item.path}
                                        aria-label={collapsed ? item.label : undefined}
                                        onClick={(e: MouseEvent<HTMLAnchorElement>) => {
                                            if (
                                                e.metaKey ||
                                                e.ctrlKey ||
                                                e.shiftKey ||
                                                e.button !== 0
                                            )
                                                return;
                                            e.preventDefault();
                                            go(item.path);
                                        }}
                                        onPointerEnter={() => prefetchRoute(item.key)}
                                        sx={{
                                            height: 36,
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: collapsed ? 'center' : 'flex-start',
                                            px: 2,
                                            borderRadius: '8px',
                                            cursor: 'pointer',
                                            position: 'relative',
                                            color: isActive
                                                ? ATLAS_PALETTE.sideTextStrong
                                                : ATLAS_PALETTE.sideText,
                                            fontWeight: isActive ? 500 : 400,
                                            background: isActive
                                                ? ATLAS_PALETTE.sideActiveBg
                                                : 'transparent',
                                            // Mercury active-row recipe: subtle card lift on the
                                            // recessed sidebar surface instead of a colour fill.
                                            boxShadow: isActive
                                                ? `0 1px 2px rgba(0,0,0,0.04), 0 0 0 1px ${ATLAS_PALETTE.sideBorder}`
                                                : 'none',
                                            transition: 'all 150ms ease',
                                            '&:hover': {
                                                background: isActive
                                                    ? ATLAS_PALETTE.sideActiveBg
                                                    : ATLAS_PALETTE.slate08,
                                                color: ATLAS_PALETTE.sideTextStrong,
                                            },
                                            mb: 0.5,
                                            overflow: 'hidden',
                                            textDecoration: 'none',
                                            '&:focus-visible': {
                                                outline: `2px solid ${ATLAS_PALETTE.brandBlue}`,
                                                outlineOffset: -2,
                                            },
                                        }}
                                    >
                                        {/* Active left accent bar */}
                                        {isActive && (
                                            <Box
                                                sx={{
                                                    position: 'absolute',
                                                    left: 0,
                                                    top: 6,
                                                    bottom: 6,
                                                    width: 3,
                                                    background: ATLAS_PALETTE.sideTextStrong,
                                                    borderRadius: '0 3px 3px 0',
                                                }}
                                            />
                                        )}

                                        <Box
                                            component="span"
                                            className="material-symbols-rounded"
                                            aria-hidden="true"
                                            sx={{
                                                fontSize: 20,
                                                width: 20,
                                                lineHeight: 1,
                                                fontVariationSettings: isActive
                                                    ? "'FILL' 1"
                                                    : "'FILL' 0",
                                                flexShrink: 0,
                                            }}
                                        >
                                            {item.icon}
                                        </Box>
                                        {/* Collapsed: unread shows as a dot on the icon. */}
                                        {collapsed && item.unreadKey !== undefined && !!count && (
                                            <Box
                                                aria-hidden="true"
                                                sx={{
                                                    position: 'absolute',
                                                    top: 6,
                                                    right: 10,
                                                    width: 8,
                                                    height: 8,
                                                    borderRadius: '50%',
                                                    background: ATLAS_PALETTE.error,
                                                }}
                                            />
                                        )}
                                        {!collapsed && (
                                            <>
                                                <Typography
                                                    sx={{
                                                        ml: 3,
                                                        flex: 1,
                                                        fontSize: 13,
                                                        fontWeight: 'inherit',
                                                        color: 'inherit',
                                                    }}
                                                >
                                                    {item.label}
                                                </Typography>

                                                {count !== undefined &&
                                                    (() => {
                                                        // Notifications: red pill when > 0, hidden when 0.
                                                        if (item.unreadKey !== undefined) {
                                                            if (count === 0) return null;
                                                            return (
                                                                <Box
                                                                    sx={{
                                                                        display: 'inline-flex',
                                                                        alignItems: 'center',
                                                                        justifyContent: 'center',
                                                                        minWidth: 18,
                                                                        fontFamily:
                                                                            '"JetBrains Mono", monospace',
                                                                        fontSize: '0.6875rem',
                                                                        fontWeight: 600,
                                                                        letterSpacing: '0.02em',
                                                                        color: ATLAS_PALETTE.onAccent,
                                                                        background:
                                                                            ATLAS_PALETTE.error,
                                                                        padding: '2px 8px',
                                                                        borderRadius: '9999px',
                                                                        fontVariantNumeric:
                                                                            'tabular-nums',
                                                                        flexShrink: 0,
                                                                    }}
                                                                >
                                                                    {count}
                                                                </Box>
                                                            );
                                                        }
                                                        // Every other row: generic mono caption, always rendered (including 0).
                                                        return (
                                                            <Box
                                                                sx={{
                                                                    fontFamily:
                                                                        '"JetBrains Mono", monospace',
                                                                    fontSize: '0.6875rem',
                                                                    fontWeight: 400,
                                                                    color: ATLAS_PALETTE.sideMuted,
                                                                    textAlign: 'right',
                                                                    flexShrink: 0,
                                                                    ml: 2,
                                                                }}
                                                            >
                                                                {count}
                                                            </Box>
                                                        );
                                                    })()}
                                            </>
                                        )}
                                    </Box>
                                </Tooltip>
                            );
                        })}
                    </Box>
                ))}
            </Box>

            {!collapsed && (
                <Typography
                    sx={{
                        fontSize: 11,
                        color: ATLAS_PALETTE.sideMuted,
                        textAlign: 'center',
                        px: 4,
                        py: 3,
                        lineHeight: 1.5,
                    }}
                >
                    Developed by{' '}
                    <Box
                        component="button"
                        type="button"
                        onClick={() => go('/about')}
                        sx={{
                            color: ATLAS_PALETTE.sideText,
                            fontWeight: 500,
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            font: 'inherit',
                            cursor: 'pointer',
                            textDecoration: 'none',
                            '&:hover': { textDecoration: 'underline' },
                        }}
                    >
                        sspart
                    </Box>
                </Typography>
            )}

            <Divider sx={{ borderColor: ATLAS_PALETTE.sideBorder }} />

            {/* Account and the collapse toggle share the bottom row; stacked on the rail. */}
            <Box
                sx={{
                    display: 'flex',
                    flexDirection: collapsed ? 'column' : 'row',
                    alignItems: 'center',
                    gap: 1,
                    p: collapsed ? 2 : 3,
                }}
            >
                <Box sx={{ flex: 1, minWidth: 0, width: collapsed ? 'auto' : undefined }}>
                    <UserMenu onNavigate={go} compact={collapsed} />
                </Box>
                <Tooltip
                    title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    placement={collapsed ? 'right' : 'top'}
                >
                    <IconButton
                        size="small"
                        onClick={toggleCollapsed}
                        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        aria-expanded={!collapsed}
                        data-testid="sidenav-toggle"
                        sx={{ color: ATLAS_PALETTE.sideMuted }}
                    >
                        <Box
                            component="span"
                            className="material-symbols-rounded"
                            aria-hidden="true"
                            sx={{
                                fontSize: 20,
                                lineHeight: 1,
                                transform: collapsed ? 'none' : 'rotate(180deg)',
                            }}
                        >
                            chevron_right
                        </Box>
                    </IconButton>
                </Tooltip>
            </Box>
        </Box>
    );
}
