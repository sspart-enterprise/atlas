import Box from '@mui/material/Box';
import { HeroEmptyState } from '../../components/HeroEmptyState.js';
import { COLOR } from '../../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    onAdd: () => void;
}

const BULLETS = [
    'AES-256-GCM at rest with a per-install workspace key',
    'Decrypted only in memory during a clone — never written to disk',
    'Scoped per project so a leaked token can’t reach unrelated repos',
    'Delete a credential to revoke instantly',
];

export function CredentialsEmptyState({ onAdd }: Props) {
    return (
        <HeroEmptyState
            icon={<SspartIcon
                name='key'
                size={28}
                style={{
                    color: COLOR.brand.fg
                }} />}
            title="No credentials yet."
            description={
                <>
                    Add a git credential and Atlas can clone your repos for you — no shell commands,
                    no tokens floating around in env files.
                </>
            }
            primaryAction={
                <Box
                    sx={{
                        p: 2.5,
                        border: `1px solid ${COLOR.border.base}`,
                        borderRadius: '12px',
                        textAlign: 'left',
                        bgcolor: COLOR.bg.elevated,
                    }}
                >
                    <Box
                        sx={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 2,
                            mb: { xs: 1.5, sm: 0 },
                        }}
                    >
                        <Box
                            sx={{
                                width: 36,
                                height: 36,
                                borderRadius: '10px',
                                bgcolor: COLOR.neutral.bg,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                            }}
                        >
                            <SspartIcon
                                name='plus'
                                size={20}
                                style={{
                                    color: COLOR.brand.fg
                                }} />
                        </Box>
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                            <SspartText
                                weight={600}
                                sx={{
                                    mb: 0.25
                                }}>
                                Add your first credential
                            </SspartText>
                            <SspartText variant='body3' tone='secondary'>
                                Personal Access Token — encrypted at rest with AES-256-GCM, scoped
                                per project.
                            </SspartText>
                        </Box>
                        <Box
                            sx={{
                                display: { xs: 'none', sm: 'inline-flex' }
                            }}>
                            <SspartButton icon='plus' onClick={onAdd}>
                                Add credential
                            </SspartButton>
                        </Box>
                    </Box>
                    {/* Mobile: button drops below, full width. Desktop hides this copy. */}
                    <Box
                        sx={{
                            display: { xs: 'inline-flex', sm: 'none' }
                        }}>
                        <SspartButton icon='plus' onClick={onAdd} fullWidth>
                            Add credential
                        </SspartButton>
                    </Box>
                </Box>
            }
            supplemental={
                <Box
                    sx={{
                        p: 2.5,
                        border: `1px solid ${COLOR.border.base}`,
                        borderRadius: '12px',
                        textAlign: 'left',
                        bgcolor: COLOR.bg.elevated,
                    }}
                >
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                        <SspartIcon
                            name='lock'
                            size={18}
                            style={{
                                color: COLOR.brand.fg
                            }} />
                        <SspartText variant='body3' weight={600}>
                            How we store credentials
                        </SspartText>
                    </Box>
                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        {BULLETS.map((b) => (
                            <Box key={b} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
                                <SspartIcon
                                    name='check-circle'
                                    size={16}
                                    style={{
                                        color: COLOR.brand.fg
                                    }} />
                                <SspartText variant='body3' tone='secondary'>
                                    {b}
                                </SspartText>
                            </Box>
                        ))}
                    </Box>
                </Box>
            }
        />
    );
}
