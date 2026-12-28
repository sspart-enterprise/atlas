import { useState, type MouseEvent, type ReactElement } from 'react';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Divider from '@mui/material/Divider';
import ListSubheader from '@mui/material/ListSubheader';
import { COLOR } from '../../theme/colors.js';

import { SspartIcon } from '@sspart/ui/icon';
import { iconFor } from '../../theme/icons.js';

import { SspartIconButton } from '@sspart/ui/button';

interface Props {
    onRename: () => void;
    onEditGuardrails: () => void;
    onManageSecrets: () => void;
    onDelete: () => void;
    // Theme 09b — AI-Readiness Agent trigger. Optional so consumers
    // that don't wire it (e.g., a future read-only project view)
    // don't have to bother; menu item hidden when absent.
    onGenerateAiScaffold?: () => void;
    /** When false, the AI-Readiness item shows as disabled and says why
     *  (no cloned repo yet). */
    aiScaffoldEnabled?: boolean;
}

interface Item {
    key: string;
    icon: string;
    label: string;
    onSelect?: () => void;
    disabled?: boolean;
    disabledReason?: string;
    danger?: boolean;
    group: 'EDIT' | 'WORKSPACE';
}

export function ProjectActionsMenu({
    onRename,
    onEditGuardrails,
    onManageSecrets,
    onDelete,
    onGenerateAiScaffold,
    aiScaffoldEnabled = true,
}: Props) {
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const open = Boolean(anchor);

    function close() {
        setAnchor(null);
    }

    function pick(action?: () => void) {
        close();
        action?.();
    }

    const items: Item[] = [
        {
            key: 'rename',
            icon: 'edit',
            label: 'Rename project…',
            group: 'EDIT',
            onSelect: onRename,
        },
        {
            key: 'guardrails',
            icon: 'shield',
            label: 'Edit guard-rails',
            group: 'EDIT',
            onSelect: onEditGuardrails,
        },
        {
            key: 'secrets',
            icon: 'key',
            label: 'Manage Secrets',
            group: 'WORKSPACE',
            onSelect: onManageSecrets,
        },
        ...(onGenerateAiScaffold
            ? [
                  {
                      key: 'ai-scaffold',
                      icon: 'rocket_launch',
                      label: 'Generate AI scaffold…',
                      group: 'WORKSPACE' as const,
                      disabled: !aiScaffoldEnabled,
                      ...(aiScaffoldEnabled ? {} : { disabledReason: 'Needs a cloned repo first' }),
                      onSelect: onGenerateAiScaffold,
                  },
              ]
            : []),
        {
            key: 'delete',
            icon: 'delete',
            label: 'Delete project…',
            group: 'WORKSPACE',
            danger: true,
            onSelect: onDelete,
        },
    ];

    let lastGroup: Item['group'] | null = null;

    return (
        <>
            <SspartIconButton
                icon='more'
                label="Project actions"
                size="small"
                onClick={(e: MouseEvent<HTMLButtonElement>) => setAnchor(e.currentTarget)} />
            <Menu
                anchorEl={anchor}
                open={open}
                onClose={close}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                slotProps={{ paper: { sx: { minWidth: 248, borderRadius: '10px', mt: 0.5 } } }}
            >
                {/* Flat children: MenuList's arrow-key focus walks its direct
                    children, so wrapping items in a Box left ArrowUp/Down dead. */}
                {items.flatMap((it) => {
                    const showGroupHeader = it.group !== lastGroup;
                    lastGroup = it.group;
                    const out: ReactElement[] = [];
                    if (showGroupHeader) {
                        if (it.group !== 'EDIT') out.push(<Divider key={`${it.key}-div`} sx={{ my: 0.5 }} />);
                        out.push(
                            <ListSubheader
                                key={`${it.key}-head`}
                                disableSticky
                                sx={{
                                    px: 1,
                                    pt: 0.5,
                                    pb: 0.25,
                                    lineHeight: 1.5,
                                    fontSize: 10,
                                    fontWeight: 600,
                                    color: COLOR.text.secondary,
                                    bgcolor: 'transparent'
                                }}
                            >
                                {it.group === 'EDIT' ? 'Edit' : 'Workspace'}
                            </ListSubheader>
                        );
                    }
                    out.push(
                        <MenuItem
                            key={it.key}
                            onClick={() => {
                                if (it.disabled) return;
                                pick(it.onSelect);
                            }}
                            disabled={Boolean(it.disabled)}
                            sx={{
                                py: 0.75,
                                color: it.danger ? COLOR.error.fg : COLOR.text.primary,
                                '&:hover': {
                                    background: it.danger
                                        ? 'rgba(220,38,38,.08)'
                                        : COLOR.neutral.bg,
                                },
                            }}
                        >
                            <ListItemIcon
                                sx={{
                                    minWidth: 28,
                                    color: it.danger ? COLOR.error.fg : COLOR.text.secondary,
                                }}
                            >
                                <SspartIcon name={iconFor(it.icon)} size={18} />
                            </ListItemIcon>
                            <ListItemText
                                primary={it.label}
                                // A disabled item gets no pointer events, so a
                                // tooltip could never explain it; say why inline.
                                secondary={it.disabledReason}
                                slotProps={{
                                    primary: { sx: { fontSize: 13 } },
                                    secondary: { sx: { fontSize: 11.5 } },
                                }}
                            />
                        </MenuItem>
                    );
                    return out;
                })}
            </Menu>
        </>
    );
}
