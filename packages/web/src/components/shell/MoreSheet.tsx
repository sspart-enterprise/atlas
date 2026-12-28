import Box from '@mui/material/Box';
import SwipeableDrawer from '@mui/material/SwipeableDrawer';
import Typography from '@mui/material/Typography';
import { useNavigate } from 'react-router-dom';
import { TOUCH } from '../../theme/tokens.js';
import { COLOR } from '../../theme/colors.js';
import { useSidenavCounts } from '../../hooks/useSidenavCounts.js';
import { prefetchRoute } from '../../utils/prefetchRoute.js';
import { useConfirmLeave } from '../../hooks/useDraftGuard.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { ADMIN_NAV_ITEM } from '../Sidenav.js';
import { keyActivate } from '../../utils/keyActivate.js';

interface Props {
    open: boolean;
    onClose: () => void;
}

interface MoreItem {
    key: string;
    label: string;
    icon: string;
    path: string;
    countKey?: 'notifications';
}

// Mirrors the desktop sidenav (`Sidenav.tsx` NAV_GROUPS) — every entry the
// sidenav offers must also be reachable from the mobile More sheet so phone
// users don't lose access to Analytics, Marketplace, MCP Tools, or Reminders.
// The flat list is grouped in the same Workspace → Agents → Alerts & Admin
// order as the sidenav; icons match the sidenav so the same affordance shows
// in both surfaces.
const ITEMS: MoreItem[] = [
    // Workspace (skipping Dashboard / Tasks / Queue — those are
    // top-level BottomNav tabs).
    { key: 'scratch-pad', label: 'Scratch Pad', icon: 'sticky_note_2', path: '/scratch-pad' },
    { key: 'chat', label: 'Chat', icon: 'assistant', path: '/chat' },
    { key: 'projects', label: 'Projects', icon: 'folder_open', path: '/projects' },
    { key: 'search', label: 'Search', icon: 'search', path: '/search' },
    { key: 'analytics', label: 'Analytics', icon: 'analytics', path: '/analytics' },
    { key: 'terminal', label: 'Terminal', icon: 'terminal', path: '/terminal' },
    {
        key: 'terminal-standalone',
        label: 'Standalone',
        icon: 'folder_open',
        path: '/terminal/standalone',
    },
    // Agents — smart_toy mirrors the Sidenav Agents icon.
    { key: 'workflows', label: 'Workflows', icon: 'account_tree', path: '/workflows' },
    { key: 'agents', label: 'Agents', icon: 'smart_toy', path: '/agents' },
    { key: 'marketplace', label: 'Marketplace', icon: 'storefront', path: '/agents/marketplace' },
    { key: 'mcp-tools', label: 'MCP Tools', icon: 'build', path: '/agents/mcp-tools' },
    // Alerts & Admin.
    {
        key: 'notifications',
        label: 'Notifications',
        icon: 'notifications',
        path: '/notifications',
        countKey: 'notifications',
    },
    { key: 'reminders', label: 'Reminders', icon: 'alarm', path: '/reminders' },
    { key: 'guardrails', label: 'Guard-rails', icon: 'shield', path: '/guardrails' },
    { key: 'settings', label: 'Preferences', icon: 'settings', path: '/settings' },
    { key: 'about', label: 'Help & About', icon: 'help', path: '/about' },
];

export function MoreSheet({ open, onClose }: Props) {
    const navigate = useNavigate();
    const confirmLeave = useConfirmLeave();
    const counts = useSidenavCounts();
    // Admin goes just above Help & About, which stays last (sidenav parity).
    const items =
        useCurrentUser()?.org_role === 'admin'
            ? [...ITEMS.slice(0, -1), ADMIN_NAV_ITEM, ...ITEMS.slice(-1)]
            : ITEMS;

    const go = (path: string) => {
        onClose();
        confirmLeave(() => navigate(path));
    };

    return (
        // Swipeable so the grab handle actually works: drag the sheet down to
        // dismiss. Swipe-to-open is off — the bottom edge belongs to the
        // BottomNav and the iOS home gesture; the More tab opens it.
        <SwipeableDrawer
            anchor="bottom"
            open={open}
            onClose={onClose}
            onOpen={() => {}}
            disableSwipeToOpen
            // SwipeableDrawer keeps a closed sheet mounted by default; with
            // swipe-to-open off there's no reason to, and it duplicated the
            // sheet's text (e.g. "More") in the page while closed.
            ModalProps={{ keepMounted: false }}
            slotProps={{
                paper: {
                    sx: {
                        borderTopLeftRadius: 16,
                        borderTopRightRadius: 16,
                        paddingBottom: 'env(safe-area-inset-bottom)',
                        background: COLOR.bg.elevated,
                    },
                },
            }}
        >
            <Box sx={{ pt: 1, pb: 2 }}>
                <Box
                    sx={{
                        width: 36,
                        height: 4,
                        borderRadius: 2,
                        background: COLOR.neutral.bg,
                        mx: 'auto',
                        mb: 1.5,
                    }}
                />
                <Box
                    sx={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        pl: 2.5,
                        pr: 1,
                        pb: 1,
                    }}
                >
                    <Typography
                        sx={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: COLOR.text.secondary
                        }}
                    >
                        More
                    </Typography>
                </Box>
                {items.map((item) => {
                    const count = item.countKey ? counts[item.countKey] : 0;
                    return (
                        <Box
                            key={item.key}
                            onClick={() => go(item.path)}
                            {...keyActivate(() => go(item.path), 'link')}
                            onPointerEnter={() => prefetchRoute(item.key)}
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 2,
                                px: 2.5,
                                minHeight: TOUCH.rowMin,
                                cursor: 'pointer',
                                transition: 'background 150ms ease',
                                '&:hover': { background: COLOR.neutral.bg },
                                '&:active': { background: COLOR.neutral.bg },
                            }}
                        >
                            <Box
                                component="span"
                                className="material-symbols-rounded"
                                aria-hidden="true"
                                sx={{
                                    fontSize: 24,
                                    color: COLOR.text.secondary,
                                    width: 24,
                                }}
                            >
                                {item.icon}
                            </Box>
                            <Typography
                                sx={{
                                    flex: 1,
                                    fontSize: 15,
                                    fontWeight: 500,
                                    color: COLOR.text.primary,
                                }}
                            >
                                {item.label}
                            </Typography>
                            {item.countKey && count > 0 && (
                                <Box
                                    sx={{
                                        minWidth: 20,
                                        height: 20,
                                        px: 0.75,
                                        borderRadius: '9999px',
                                        background: COLOR.error.fill,
                                        color: COLOR.error.onFill,
                                        fontSize: 11,
                                        fontWeight: 600,
                                        fontFamily: '"JetBrains Mono", monospace',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                    }}
                                >
                                    {count}
                                </Box>
                            )}
                            <Box
                                component="span"
                                className="material-symbols-rounded"
                                aria-hidden="true"
                                sx={{ fontSize: 20, color: COLOR.text.secondary }}
                            >
                                chevron_right
                            </Box>
                        </Box>
                    );
                })}

                <Box
                    sx={{
                        mt: 1.5,
                        pt: 1.5,
                        px: 2.5,
                        borderTop: `1px solid ${COLOR.border.base}`,
                    }}
                >
                    <Typography
                        sx={{
                            fontSize: 11,
                            color: COLOR.text.secondary,
                            textAlign: 'center',
                        }}
                    >
                        Developed by{' '}
                        <Box
                            component="button"
                            type="button"
                            onClick={() => go('/about')}
                            sx={{
                                color: COLOR.brand.fg,
                                textDecoration: 'none',
                                fontWeight: 500,
                                background: 'none',
                                border: 'none',
                                padding: 0,
                                font: 'inherit',
                                cursor: 'pointer',
                                '&:hover': { textDecoration: 'underline' },
                            }}
                        >
                            sspart
                        </Box>
                    </Typography>
                </Box>
            </Box>
        </SwipeableDrawer>
    );
}
