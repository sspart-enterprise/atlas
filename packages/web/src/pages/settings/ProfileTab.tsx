import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useUpdatePreferences } from '../../hooks/usePreferences.js';
import { useToast } from '../../hooks/useToast.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { SettingsSection } from './SettingsSection.js';
import { AccentColorPicker } from './AccentColorPicker.js';
import { ThemeModeToggle } from '../../components/ThemeModeToggle.js';
import { ChangePasswordForm } from '../../components/ChangePasswordForm.js';

export function ProfileTab() {
    const toast = useToast();
    const user = useCurrentUser();
    const updatePrefs = useUpdatePreferences();

    const [displayName, setDisplayName] = useState(user?.display_name ?? '');

    // Accent color is click-driven (no typing buffer needed), so it reads
    // straight off the query cache, which useUpdatePreferences patches
    // optimistically so the ring updates instantly on mobile.
    const accentColor = user?.accent_color ?? '#2E2E2E';

    useEffect(() => {
        if (user) setDisplayName(user.display_name);
    }, [user]);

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
        <Box sx={{ maxWidth: { md: '50%' } }}>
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
                                    e.key === 'Enter' && (e.target as HTMLInputElement).blur()
                                }
                            />
                            <Typography sx={{ fontSize: 11, color: ATLAS_PALETTE.slate60, mt: 1 }}>
                                Shown on your assignee chip across the app.
                            </Typography>
                        </Box>
                    </Row>

                    <Row label="Accent Color">
                        <AccentColorPicker value={accentColor} onChange={commitAccent} />
                    </Row>

                    <Row label="Appearance">
                        <ThemeModeToggle />
                        <Typography sx={{ fontSize: 11, color: ATLAS_PALETTE.slate60, mt: 1.5 }}>
                            Light or dark. Saved in this browser and applied immediately across the
                            app.
                        </Typography>
                    </Row>
                </Box>
            </SettingsSection>
            {user?.has_password && (
                <SettingsSection
                    title="Password"
                    subtitle="Changing it signs you out on your other devices."
                >
                    <ChangePasswordForm onDone={() => toast.show({ message: 'Password changed' })} />
                </SettingsSection>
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
