import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import { useCurrentUser, useLogout } from '../hooks/useAuth.js';
import { InitialAvatar } from './InitialAvatar.js';

interface Props {
    /** How Preferences navigates; the Sidenav passes its draft-guarded `go`. */
    onNavigate?: (path: string) => void;
}

export function UserMenu({ onNavigate }: Props) {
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
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'flex-start',
                    gap: '10px',
                    px: 2,
                    py: 1.5,
                    width: '100%',
                    borderRadius: '8px',
                    textAlign: 'left',
                    transition: 'all 150ms ease',
                    '&:hover': { background: ATLAS_PALETTE.slate08 },
                }}
            >
                <InitialAvatar
                    name={name}
                    color={user?.accent_color || ATLAS_PALETTE.sideTextStrong}
                    size={28}
                    fontSize={13}
                    fontWeight={600}
                />
                <Box sx={{ flex: 1, lineHeight: 1.2, minWidth: 0 }}>
                    <Typography
                        sx={{
                            fontSize: 13,
                            fontWeight: 500,
                            color: ATLAS_PALETTE.sideTextStrong,
                            display: 'block',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {name}
                    </Typography>
                    <Typography
                        sx={{ fontSize: 11, color: ATLAS_PALETTE.sideMuted, display: 'block' }}
                    >
                        {user?.org_role === 'admin' ? 'Admin' : 'Member'}
                    </Typography>
                </Box>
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
                {user?.org_role === 'admin' && (
                    <MenuItem
                        onClick={() => {
                            setAnchor(null);
                            go('/admin/license');
                        }}
                    >
                        License
                    </MenuItem>
                )}
                <MenuItem onClick={signOut}>Sign out</MenuItem>
            </Menu>
        </>
    );
}
