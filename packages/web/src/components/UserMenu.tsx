import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { COLOR } from '../theme/colors.js';
import { useCurrentUser, useLogout } from '../hooks/useAuth.js';
import { InitialAvatar } from './InitialAvatar.js';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    /** How Preferences navigates; the Sidenav passes its draft-guarded `go`. */
    onNavigate?: (path: string) => void;
    /** Avatar only, for the collapsed sidenav. */
    compact?: boolean;
}

export function UserMenu({ onNavigate, compact = false }: Props) {
    const navigate = useNavigate();
    const user = useCurrentUser();
    const logout = useLogout();
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const go = onNavigate ?? navigate;
    const name = user?.display_name ?? '';

    const signOut = () => {
        setAnchor(null);
        logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) });
    };

    return (
        <>
            <ButtonBase
                onClick={(e) => setAnchor(e.currentTarget)}
                aria-haspopup="menu"
                aria-expanded={anchor ? true : undefined}
                aria-label={compact ? `Account: ${name}` : undefined}
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: compact ? 'center' : 'flex-start',
                    gap: '10px',
                    px: 1,
                    py: 0.75,
                    width: '100%',
                    borderRadius: '8px',
                    textAlign: 'left',
                    transition: 'all 150ms ease',
                    '&:hover': { background: COLOR.neutral.bg },
                }}
            >
                <InitialAvatar
                    name={name}
                    color={user?.accent_color || COLOR.text.primary}
                    size={28}
                    fontSize={13}
                    fontWeight={600}
                />
                {!compact && (
                    <Box sx={{ flex: 1, lineHeight: 1.2, minWidth: 0 }}>
                        <SspartText
                            variant='body3'
                            weight={500}
                            truncate
                            sx={{
                                display: 'block'
                            }}>
                            {name}
                        </SspartText>
                        <SspartText
                            variant='caption2'
                            tone='tertiary'
                            as='p'
                            sx={{
                                display: 'block'
                            }}>
                            {user?.org_role === 'admin' ? 'Admin' : 'Member'}
                        </SspartText>
                    </Box>
                )}
            </ButtonBase>
            <Menu
                anchorEl={anchor}
                open={anchor !== null}
                onClose={() => setAnchor(null)}
                anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
                transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            >
                <MenuItem
                    onClick={() => {
                        setAnchor(null);
                        go('/settings');
                    }}
                >
                    Preferences
                </MenuItem>
                <MenuItem onClick={signOut}>Sign out</MenuItem>
            </Menu>
        </>
    );
}
