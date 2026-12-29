// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useUpdatePreferences } from '../../hooks/usePreferences.js';
import { useToast } from '../../hooks/useToast.js';
import { SettingsSection } from './SettingsSection.js';
import { AccentColorPicker } from './AccentColorPicker.js';
import { ThemeModeToggle } from '../../components/ThemeModeToggle.js';
import { ChangePasswordForm } from '../../components/ChangePasswordForm.js';
import { SspartTextField } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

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
                            <SspartTextField
                                value={displayName}
                                onKeyDown={(e) =>
                                    e.key === 'Enter' && (e.target as HTMLInputElement).blur()
                                }
                                onChange={setDisplayName}
                                onBlur={commitName}
                                aria-label='Display Name'
                                maxLength={100} />
                            <SspartText
                                variant='caption2'
                                tone='secondary'
                                as='p'
                                sx={{
                                    mt: 0.5
                                }}>
                                Shown on your assignee chip across the app.
                            </SspartText>
                        </Box>
                    </Row>

                    <Row label="Accent Color">
                        <AccentColorPicker value={accentColor} onChange={commitAccent} />
                    </Row>

                    <Row label="Appearance">
                        <ThemeModeToggle />
                        <SspartText
                            variant='caption2'
                            tone='secondary'
                            as='p'
                            sx={{
                                mt: 0.75
                            }}>
                            Light or dark. Saved in this browser and applied immediately across the
                            app.
                        </SspartText>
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
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, mb: 2.5 }}>
            <SspartText weight={600}>
                {label}
            </SspartText>
            <Box sx={{ minWidth: 0 }}>{children}</Box>
        </Box>
    );
}
