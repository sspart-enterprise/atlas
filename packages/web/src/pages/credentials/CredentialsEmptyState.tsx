import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import VpnKeyOutlined from '@mui/icons-material/VpnKeyOutlined';
import AddRounded from '@mui/icons-material/AddRounded';
import LockOutlined from '@mui/icons-material/LockOutlined';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutlined';
import { HeroEmptyState } from '../../components/HeroEmptyState.js';
import { COLOR } from '../../theme/colors.js';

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
            icon={<VpnKeyOutlined sx={{ color: COLOR.brand.fg, fontSize: 28 }} />}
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
                            <AddRounded sx={{ color: COLOR.brand.fg, fontSize: 20 }} />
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
                        <Button
                            variant="contained"
                            color="success"
                            startIcon={<AddRounded />}
                            onClick={onAdd}
                            sx={{
                                textTransform: 'none',
                                fontWeight: 600,
                                display: { xs: 'none', sm: 'inline-flex' },
                            }}
                        >
                            Add credential
                        </Button>
                    </Box>
                    {/* Mobile: button drops below, full width. Desktop hides this copy. */}
                    <Button
                        variant="contained"
                        color="success"
                        startIcon={<AddRounded />}
                        onClick={onAdd}
                        fullWidth
                        sx={{
                            textTransform: 'none',
                            fontWeight: 600,
                            display: { xs: 'inline-flex', sm: 'none' },
                        }}
                    >
                        Add credential
                    </Button>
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
                        <LockOutlined sx={{ color: COLOR.brand.fg, fontSize: 18 }} />
                        <Typography
                            sx={{ fontSize: 13, fontWeight: 600, color: COLOR.text.primary }}
                        >
                            How we store credentials
                        </Typography>
                    </Box>
                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        {BULLETS.map((b) => (
                            <Box key={b} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
                                <CheckCircleOutline
                                    sx={{ color: COLOR.brand.fg, fontSize: 16, mt: '2px' }}
                                />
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
