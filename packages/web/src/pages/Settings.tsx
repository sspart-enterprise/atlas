import { Navigate, useSearchParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import CircularProgress from '@mui/material/CircularProgress';
import PersonOutlineRounded from '@mui/icons-material/PersonOutlineRounded';
import NotificationsRounded from '@mui/icons-material/NotificationsRounded';
import SyncRounded from '@mui/icons-material/SyncRounded';
import { useSettings } from '../hooks/useSettings.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import { ProfileTab } from './settings/ProfileTab.js';
import { NotificationsTab } from './settings/NotificationsTab.js';
import { JiraTab } from './settings/JiraTab.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { PageHeader } from '../components/PageHeader.js';

const TAB_KEYS = ['profile', 'notifications', 'jira'] as const;
// These org-level tabs moved under Admin; old links follow them.
const MOVED_TO_ADMIN = ['secrets', 'models'];
type TabKey = (typeof TAB_KEYS)[number];

function isTabKey(value: string | null): value is TabKey {
    return value !== null && (TAB_KEYS as readonly string[]).includes(value);
}

// Legacy `?tab=telegram` URLs from before the settings-tab rename still
// redirect to the current Notifications tab so any old bookmarks keep working.
function coerceTab(raw: string | null): TabKey {
    if (raw === 'telegram') return 'notifications';
    return isTabKey(raw) ? raw : 'profile';
}

export function Settings() {
    useSetPageTitle('Preferences');
    const { data: settings, isLoading } = useSettings();
    const user = useCurrentUser();
    const isAdmin = user?.org_role === 'admin';
    const [searchParams, setSearchParams] = useSearchParams();
    const rawTab = searchParams.get('tab');
    const tab: TabKey = coerceTab(rawTab);
    if (rawTab && MOVED_TO_ADMIN.includes(rawTab)) return <Navigate to={`/admin/${rawTab}`} replace />;
    // Help & About is its own page now, the last sidenav row.
    if (rawTab === 'help') return <Navigate to="/about" replace />;

    function setTab(next: TabKey) {
        const params = new URLSearchParams(searchParams);
        if (next === 'profile') {
            params.delete('tab');
        } else {
            params.set('tab', next);
        }
        setSearchParams(params, { replace: true });
    }

    if (isLoading) {
        return (
            <Box sx={{ p: 6, display: 'flex', justifyContent: 'center' }}>
                <CircularProgress size={32} sx={{ color: ATLAS_PALETTE.green }} />
            </Box>
        );
    }

    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="settings"
                title="Preferences"
                subtitle={`${user?.display_name ?? ''} · ${isAdmin ? 'org admin' : 'member'} · ${settings?.org_name ?? ''}`}
            />

            {/* Tab bar */}
            <Box sx={{ borderBottom: `1px solid ${ATLAS_PALETTE.slate10}`, mb: 5 }}>
                <Tabs
                    value={tab}
                    onChange={(_, v: TabKey) => setTab(v)}
                    variant="scrollable"
                    scrollButtons={false}
                    sx={{
                        minHeight: 44,
                        '& .MuiTabs-indicator': {
                            backgroundColor: ATLAS_PALETTE.brandBlue,
                            height: 2,
                        },
                        '& .MuiTab-root': {
                            minHeight: 44,
                            fontSize: 13,
                            textTransform: 'none',
                            fontWeight: 500,
                            color: ATLAS_PALETTE.slate60,
                            gap: 1.5,
                            '&.Mui-selected': { color: ATLAS_PALETTE.slate, fontWeight: 600 },
                        },
                        '& .MuiTab-iconWrapper': { mb: '0 !important', mr: 1 },
                    }}
                >
                    <Tab
                        value="profile"
                        label="Profile"
                        iconPosition="start"
                        icon={<PersonOutlineRounded sx={{ fontSize: 18 }} />}
                    />
                    <Tab
                        value="notifications"
                        label="Notifications"
                        iconPosition="start"
                        icon={<NotificationsRounded sx={{ fontSize: 18 }} />}
                    />
                    <Tab
                        value="jira"
                        label="Jira"
                        iconPosition="start"
                        icon={<SyncRounded sx={{ fontSize: 18 }} />}
                    />
                </Tabs>
            </Box>

            {/* Tab body */}
            {tab === 'profile' && <ProfileTab />}
            {tab === 'notifications' && <NotificationsTab />}
            {tab === 'jira' && <JiraTab />}
        </Box>
    );
}
