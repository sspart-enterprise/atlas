import Box from '@mui/material/Box';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import type { IssuePriority } from '@atlas/shared';
import { COLOR } from '../theme/colors.js';
import { PriorityChip } from './PriorityChip.js';

import { SspartIcon } from '@sspart/ui/icon';

interface Props {
    anchorEl: HTMLElement | null;
    open: boolean;
    onClose: () => void;
    current: IssuePriority | undefined;
    onPick: (next: IssuePriority) => void;
}

const OPTIONS: IssuePriority[] = ['low', 'normal', 'high', 'urgent'];

export function PriorityPickerPopover({ anchorEl, open, onClose, current, onPick }: Props) {
    return (
        <Menu
            anchorEl={anchorEl}
            open={open}
            onClose={onClose}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            transformOrigin={{ vertical: 'top', horizontal: 'left' }}
            slotProps={{
                paper: {
                    sx: {
                        background: COLOR.bg.elevated,
                        border: `1px solid ${COLOR.border.base}`,
                        borderRadius: '10px',
                        boxShadow: '0 12px 32px rgba(0,0,14,.12)',
                        minWidth: 160,
                        mt: 0.5,
                    },
                },
            }}
        >
            {OPTIONS.map((p) => (
                <MenuItem
                    key={p}
                    onClick={() => {
                        onPick(p);
                        onClose();
                    }}
                    sx={{ py: 0.625, display: 'flex', alignItems: 'center', gap: 0.75 }}
                >
                    <PriorityChip priority={p} size="sm" />
                    {current === p && (
                        <Box
                            component="span"
                            aria-hidden="true"
                            sx={{
                                display: 'inline-flex',
                                color: COLOR.brand.fg,
                                ml: 'auto'
                            }}>
                            <SspartIcon name='check' size={18} />
                        </Box>
                    )}
                </MenuItem>
            ))}
        </Menu>
    );
}
