import { useState, useEffect, type KeyboardEvent } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import { COLOR } from '../theme/colors.js';
import { PAGE_TITLE_SX } from './PageHeader.js';

import { SspartIconButton } from '@sspart/ui/button';

interface Props {
    value: string;
    onSave: (next: string) => Promise<unknown> | unknown;
    saving?: boolean | undefined;
}

export function EditableTitle({ value, onSave, saving = false }: Props) {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(value);

    useEffect(() => {
        if (!editing) setDraft(value);
    }, [value, editing]);

    const startEdit = () => {
        setDraft(value);
        setEditing(true);
    };
    const cancel = () => {
        setDraft(value);
        setEditing(false);
    };
    const save = async () => {
        const next = draft.trim();
        if (!next || next === value) {
            cancel();
            return;
        }
        try {
            await onSave(next);
        } catch {
            // The caller's mutation toasts the reason; keep the draft open.
            return;
        }
        setEditing(false);
    };
    const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void save();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
        }
    };

    if (editing) {
        return (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flex: 1, minWidth: 0 }}>
                <TextField
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={handleKey}
                    autoFocus
                    fullWidth
                    variant="standard"
                    slotProps={{
                        htmlInput: { 'aria-label': 'Title' },
                        input: {
                            sx: {
                                fontSize: PAGE_TITLE_SX.fontSize,
                                fontWeight: 700,
                                color: COLOR.text.primary,
                                lineHeight: 1.2,
                                fontFamily: '"Inter", system-ui, sans-serif',
                            },
                        },
                    }}
                />
                <SspartIconButton
                    icon='check'
                    label="Save title"
                    tone='brand'
                    size="small"
                    onClick={() => void save()}
                    disabled={saving || !draft.trim()} />
                <SspartIconButton
                    icon='x'
                    label="Cancel title edit"
                    size="small"
                    onClick={cancel}
                    disabled={saving} />
            </Box>
        );
    }

    return (
        <Box
            sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.75,
                minWidth: 0,
                flex: 1,
                '&:hover .edit-affordance, & .edit-affordance:focus-visible': { opacity: 1 },
            }}
        >
            <Typography
                component="h1"
                onClick={startEdit}
                sx={{
                    ...PAGE_TITLE_SX,
                    cursor: 'text',
                    minWidth: 0,
                    overflowWrap: 'anywhere',
                }}
            >
                {value}
            </Typography>
            <Box
                sx={{
                    opacity: 0,
                    transition: 'opacity 120ms ease'
                }}>
                <SspartIconButton
                    icon='edit'
                    label="Edit title"
                    className="edit-affordance"
                    size="small"
                    onClick={startEdit} />
            </Box>
        </Box>
    );
}
