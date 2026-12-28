import { useRef, useState, type MouseEvent } from 'react';
import Box from '@mui/material/Box';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Divider from '@mui/material/Divider';
import { COLOR } from '../../theme/colors.js';
import { keyActivate } from '../../utils/keyActivate.js';

import { SspartIcon } from '@sspart/ui/icon';

export interface AgentCardMenuActions {
    onOpen?: () => void;
    onEdit?: () => void;
    onDuplicate?: () => void;
    onPause?: () => void;
    onDelete?: () => void;
    onExport?: () => void;
    paused?: boolean;
}

/** `name`: the agent's, so a list of cards does not read as N identical "Agent actions" buttons. */
export function AgentCardMenu({ actions, name }: { actions: AgentCardMenuActions; name?: string }) {
    const [open, setOpen] = useState(false);
    const anchorRef = useRef<HTMLDivElement | null>(null);

    function handleTrigger(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(true);
    }

    function run(fn?: () => void) {
        return (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
            fn?.();
        };
    }

    return (
        <>
            <Box
                ref={anchorRef}
                onClick={handleTrigger}
                {...keyActivate(() => setOpen(true))}
                aria-label={name ? `Actions for ${name}` : 'Agent actions'}
                aria-haspopup="menu"
                sx={{
                    width: 28,
                    height: 28,
                    borderRadius: '6px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: COLOR.text.secondary,
                    cursor: 'pointer',
                    transition: 'background 150ms ease',
                    '&:hover': { background: COLOR.neutral.bg, color: COLOR.text.primary },
                }}
            >
                <SspartIcon name='more' size={20} />
            </Box>

            <Menu
                anchorEl={anchorRef.current}
                open={open}
                onClose={() => setOpen(false)}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                slotProps={{
                    paper: {
                        sx: {
                            minWidth: 160,
                            borderRadius: '10px',
                            border: `1px solid ${COLOR.border.base}`,
                            boxShadow: '0 8px 24px rgba(0,0,14,.10)',
                            mt: 0.25,
                        },
                    },
                }}
            >
                {actions.onOpen ? (
                    <MenuItem onClick={run(actions.onOpen)}>
                        <ListItemIcon>
                            <SspartIcon
                                name='external'
                                size={18}
                                style={{
                                    color: COLOR.text.secondary
                                }} />
                        </ListItemIcon>
                        <ListItemText
                            slotProps={{
                                primary: { sx: { fontSize: 13 } },
                            }}
                        >
                            Open
                        </ListItemText>
                    </MenuItem>
                ) : null}
                {actions.onEdit ? (
                    <MenuItem onClick={run(actions.onEdit)}>
                        <ListItemIcon>
                            <SspartIcon
                                name='edit'
                                size={18}
                                style={{
                                    color: COLOR.text.secondary
                                }} />
                        </ListItemIcon>
                        <ListItemText
                            slotProps={{
                                primary: { sx: { fontSize: 13 } },
                            }}
                        >
                            Edit
                        </ListItemText>
                    </MenuItem>
                ) : null}
                {actions.onDuplicate ? (
                    <MenuItem onClick={run(actions.onDuplicate)}>
                        <ListItemIcon>
                            <SspartIcon
                                name='copy'
                                size={18}
                                style={{
                                    color: COLOR.text.secondary
                                }} />
                        </ListItemIcon>
                        <ListItemText
                            slotProps={{
                                primary: { sx: { fontSize: 13 } },
                            }}
                        >
                            Duplicate
                        </ListItemText>
                    </MenuItem>
                ) : null}
                {actions.onExport ? (
                    <MenuItem onClick={run(actions.onExport)}>
                        <ListItemIcon>
                            <SspartIcon
                                name='download'
                                size={18}
                                style={{
                                    color: COLOR.text.secondary
                                }} />
                        </ListItemIcon>
                        <ListItemText
                            slotProps={{
                                primary: { sx: { fontSize: 13 } },
                            }}
                        >
                            Export zip
                        </ListItemText>
                    </MenuItem>
                ) : null}
                {actions.onPause ? <Divider sx={{ my: 0.25 }} /> : null}
                {actions.onPause ? (
                    <MenuItem onClick={run(actions.onPause)}>
                        <ListItemIcon>
                            <SspartIcon
                                name={actions.paused ? 'play' : 'pause'}
                                size={18}
                                style={{
                                    color: COLOR.text.secondary
                                }} />
                        </ListItemIcon>
                        <ListItemText
                            slotProps={{
                                primary: { sx: { fontSize: 13 } },
                            }}
                        >
                            {actions.paused ? 'Resume' : 'Pause'}
                        </ListItemText>
                    </MenuItem>
                ) : null}
                {actions.onDelete ? <Divider sx={{ my: 0.25 }} /> : null}
                {actions.onDelete ? (
                    <MenuItem onClick={run(actions.onDelete)}>
                        <ListItemIcon>
                            <SspartIcon
                                name='trash'
                                size={18}
                                style={{
                                    color: COLOR.error.fg
                                }} />
                        </ListItemIcon>
                        <ListItemText
                            slotProps={{
                                primary: { sx: { fontSize: 13, color: COLOR.error.fg } },
                            }}
                        >
                            Delete
                        </ListItemText>
                    </MenuItem>
                ) : null}
            </Menu>
        </>
    );
}
