import { Suspense, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import VpnKeyOutlined from '@mui/icons-material/VpnKeyOutlined';
import RestartAltRounded from '@mui/icons-material/RestartAltRounded';
import FileDownloadOutlined from '@mui/icons-material/FileDownloadOutlined';
import FileUploadOutlined from '@mui/icons-material/FileUploadOutlined';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useUpdatePreferences } from '../../hooks/usePreferences.js';
import { useCredentials } from '../../hooks/useCredentials.js';
import { useToast } from '../../hooks/useToast.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { SettingsSection } from './SettingsSection.js';
import { SecretsBundleDialog } from './SecretsBundleDialog.js';
import { AccentColorPicker } from './AccentColorPicker.js';
import { ThemeModeToggle } from '../../components/ThemeModeToggle.js';
import { lazyNamed } from '../../utils/lazyNamed.js';
// Lazy: pulls in entity-list hooks (projects/tasks/agents) that
// otherwise fire on every Settings cold-load even when the modal is closed.
const ResetWorkspaceModal = lazyNamed(
    () => import('./ResetWorkspaceModal.js'),
    'ResetWorkspaceModal'
);

const MONO = '"JetBrains Mono", monospace';

export function ProfileTab() {
    const navigate = useNavigate();
    const toast = useToast();
    const user = useCurrentUser();
    const isAdmin = user?.org_role === 'admin';
    const { data: credentials = [] } = useCredentials();
    const updatePrefs = useUpdatePreferences();

    const [displayName, setDisplayName] = useState(user?.display_name ?? '');
    const [resetOpen, setResetOpen] = useState(false);
    const [bundleMode, setBundleMode] = useState<'export' | 'import' | null>(null);

    // Accent color is click-driven (no typing buffer needed), so it reads
    // straight off the query cache, which useUpdatePreferences patches
    // optimistically so the ring updates instantly on mobile.
    const accentColor = user?.accent_color ?? '#2E2E2E';

    useEffect(() => {
        if (user) setDisplayName(user.display_name);
    }, [user]);

    const credentialsSummary = useMemo(() => {
        if (credentials.length === 0) return null;
        const labels = credentials
            .slice(0, 3)
            .map((c) => `${c.host === 'github' ? 'GitHub' : c.host} (${c.label})`);
        if (credentials.length > 3) labels.push(`+${credentials.length - 3} more`);
        return `${credentials.length} ${credentials.length === 1 ? 'token' : 'tokens'} stored · ${labels.join(' · ')}`;
    }, [credentials]);

    function commitName() {
        if (!displayName.trim()) {
            // A blank name is never saved; don't leave it looking saved.
            setDisplayName(user?.display_name ?? '');
            return;
        }
        if (displayName.trim() !== user?.display_name) {
            updatePrefs.mutate(
                { display_name: displayName.trim() },
                {
                    onSuccess: () => toast.show({ message: 'Display name updated' }),
                    onError: (err) => {
                        setDisplayName(user?.display_name ?? '');
                        toast.show({ message: 'Could not save', detail: err.message });
                    },
                }
            );
        }
    }

    function commitAccent(next: string) {
        updatePrefs.mutate(
            { accent_color: next },
            { onSuccess: () => toast.show({ message: 'Accent color updated' }) }
        );
    }

    return (
        <Box>
            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
                    gap: 6,
                    alignItems: 'flex-start',
                }}
            >
                <Box>
                    <SettingsSection title="Your profile" subtitle="How you appear across Atlas.">
                        <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                            <Row label="Display Name">
                                <Box sx={{ width: '100%' }}>
                                    <TextField
                                        fullWidth
                                        size="small"
                                        // `Row label=` renders a sibling <Typography>,
                                        // not an associated <label> — without this the
                                        // input has no accessible name.
                                        slotProps={{
                                            htmlInput: {
                                                'aria-label': 'Display Name',
                                                maxLength: 100,
                                            },
                                        }}
                                        value={displayName}
                                        onChange={(e) => setDisplayName(e.target.value)}
                                        onBlur={commitName}
                                        onKeyDown={(e) =>
                                            e.key === 'Enter' &&
                                            (e.target as HTMLInputElement).blur()
                                        }
                                    />
                                    <Typography
                                        sx={{ fontSize: 11, color: ATLAS_PALETTE.slate60, mt: 1 }}
                                    >
                                        Shown on your assignee chip across the app.
                                    </Typography>
                                </Box>
                            </Row>

                            <Row label="Accent Color">
                                <AccentColorPicker value={accentColor} onChange={commitAccent} />
                            </Row>

                            <Row label="Appearance">
                                <ThemeModeToggle />
                                <Typography
                                    sx={{ fontSize: 11, color: ATLAS_PALETTE.slate60, mt: 1.5 }}
                                >
                                    Light or dark. Saved in this browser and applied immediately
                                    across the app.
                                </Typography>
                            </Row>

                        </Box>
                    </SettingsSection>
                </Box>

                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <SettingsSection
                        title="Git Credentials"
                        subtitle="Save PATs so Atlas can clone repos without shell. Encrypted at rest with AES-256-GCM."
                    >
                        <Box
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 1.5,
                                p: 3,
                                mb: 5,
                                border: `1px solid ${ATLAS_PALETTE.slate08}`,
                                borderRadius: '8px',
                                bgcolor: ATLAS_PALETTE.cloud,
                            }}
                        >
                            <VpnKeyOutlined
                                sx={{ fontSize: 16, color: ATLAS_PALETTE.brandBlue, flexShrink: 0 }}
                            />
                            <Typography
                                sx={{
                                    fontFamily: MONO,
                                    fontSize: 12,
                                    color: ATLAS_PALETTE.slate70,
                                }}
                            >
                                {credentialsSummary ??
                                    'No credentials yet. Add one in Manage credentials.'}
                            </Typography>
                        </Box>
                        <Button
                            variant="outlined"
                            onClick={() => navigate('/settings/credentials')}
                            sx={{
                                textTransform: 'none',
                                fontWeight: 500,
                                alignSelf: 'flex-start',
                            }}
                        >
                            Manage credentials →
                        </Button>
                    </SettingsSection>

                    <SettingsSection
                        title="Move to another machine"
                        subtitle="Export every secret except git credentials — shared secrets, each project's .env secrets, the Jira token and the notification channel — into one passphrase-locked file, then import it on the new machine."
                    >
                        <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
                            <Button
                                variant="outlined"
                                startIcon={<FileDownloadOutlined sx={{ fontSize: 16 }} />}
                                onClick={() => setBundleMode('export')}
                                sx={{ textTransform: 'none', fontWeight: 500 }}
                            >
                                Export all secrets
                            </Button>
                            <Button
                                variant="outlined"
                                startIcon={<FileUploadOutlined sx={{ fontSize: 16 }} />}
                                onClick={() => setBundleMode('import')}
                                sx={{ textTransform: 'none', fontWeight: 500 }}
                            >
                                Import secrets
                            </Button>
                        </Box>
                    </SettingsSection>

                    {isAdmin && (
                        <SettingsSection
                            title="Reset"
                            subtitle="Wipes the org's projects, tasks, sub-tasks, agents, runs, notifications, saved credentials and shared secrets. People and their sign-ins stay. Git repositories on disk are not touched."
                        >
                            <Button
                                variant="outlined"
                                startIcon={<RestartAltRounded sx={{ fontSize: 16 }} />}
                                onClick={() => setResetOpen(true)}
                                sx={{
                                    textTransform: 'none',
                                    borderColor: ATLAS_PALETTE.error,
                                    color: ATLAS_PALETTE.error,
                                    '&:hover': {
                                        borderColor: ATLAS_PALETTE.error,
                                        background: 'rgba(199,83,47,.06)',
                                    },
                                }}
                            >
                                Reset Workspace
                            </Button>
                        </SettingsSection>
                    )}
                </Box>
            </Box>

            {bundleMode && (
                <SecretsBundleDialog mode={bundleMode} onClose={() => setBundleMode(null)} />
            )}
            {resetOpen && (
                <Suspense fallback={null}>
                    <ResetWorkspaceModal open onClose={() => setResetOpen(false)} />
                </Suspense>
            )}
        </Box>
    );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mb: 5 }}>
            <Typography sx={{ fontSize: 14, color: ATLAS_PALETTE.slate, fontWeight: 600 }}>
                {label}
            </Typography>
            <Box sx={{ minWidth: 0 }}>{children}</Box>
        </Box>
    );
}
