import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { HeroEmptyState } from '../../components/HeroEmptyState.js';
import { COLOR } from '../../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartButton } from '@sspart/ui/button';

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
                            <Typography
                                sx={{
                                    fontSize: 14,
                                    fontWeight: 600,
                                    color: COLOR.text.primary,
                                    mb: 0.25,
                                }}
                            >
                                Add your first credential
                            </Typography>
                            <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                                Personal Access Token — encrypted at rest with AES-256-GCM, scoped
                                per project.
                            </Typography>
                        </Box>
                        <Box
                            sx={{
                                display: { xs: 'none', sm: 'inline-flex' }
                            }}>
                            <SspartButton tone='success' icon='plus' onClick={onAdd}>
                                Add credential
                            </SspartButton>
                        </Box>
                    </Box>
                    {/* Mobile: button drops below, full width. Desktop hides this copy. */}
                    <Box
                        sx={{
                            display: { xs: 'inline-flex', sm: 'none' }
                        }}>
                        <SspartButton tone='success' icon='plus' onClick={onAdd} fullWidth>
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
                        <Typography
                            sx={{ fontSize: 13, fontWeight: 600, color: COLOR.text.primary }}
                        >
                            How we store credentials
                        </Typography>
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
                                <Typography
                                    sx={{
                                        fontSize: 13,
                                        color: COLOR.text.secondary,
                                        lineHeight: 1.5,
                                    }}
                                >
                                    {b}
                                </Typography>
                            </Box>
                        ))}
                    </Box>
                </Box>
            }
        />
    );
}
