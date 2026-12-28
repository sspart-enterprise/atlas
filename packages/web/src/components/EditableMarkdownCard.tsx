import { useState, useEffect, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import { COLOR } from '../theme/colors.js';
import { MarkdownPreview } from './MarkdownPreview.js';
import { keyActivate } from '../utils/keyActivate.js';

interface Props {
    title: string;
    value: string | null | undefined;
    placeholder?: string | undefined;
    emptyHint?: string | undefined;
    minRows?: number | undefined;
    saving?: boolean | undefined;
    /** Omit for a read-only card (viewers). */
    onSave?: ((next: string) => Promise<unknown> | unknown) | undefined;
    /** Optional metadata rendered between the title bar and the body
     *  (e.g. "Written by · author · timestamp"). */
    meta?: ReactNode | undefined;
}

export function EditableMarkdownCard({
    title,
    value,
    placeholder,
    emptyHint,
    minRows = 4,
    saving = false,
    onSave,
    meta,
}: Props) {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(value ?? '');

    useEffect(() => {
        if (!editing) setDraft(value ?? '');
    }, [value, editing]);

    const startEdit = () => {
        setDraft(value ?? '');
        setEditing(true);
    };
    const cancelEdit = () => {
        setDraft(value ?? '');
        setEditing(false);
    };
    const save = async () => {
        try {
            await onSave?.(draft);
        } catch {
            // The caller's mutation toasts the reason; keep the draft open.
            return;
        }
        setEditing(false);
    };

    const body = value?.trim();

    return (
        <Box
            sx={{
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                p: 2.5,
            }}
        >
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    mb: meta ? 0.5 : 1,
                }}
            >
                <Typography
                    component="h2"
                    sx={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: COLOR.text.secondary
                    }}
                >
                    {title}
                </Typography>
                {!editing && onSave && (
                    <Button
                        variant="text"
                        onClick={startEdit}
                        startIcon={
                            <Box
                                component="span"
                                className="material-symbols-rounded"
                                aria-hidden="true"
                                sx={{ fontSize: 16 }}
                            >
                                edit
                            </Box>
                        }
                        sx={{
                            height: 26,
                            minWidth: 0,
                            px: 0.75,
                            textTransform: 'none',
                            fontFamily: '"Inter", system-ui, sans-serif',
                            fontSize: 12,
                            color: COLOR.text.secondary,
                            '&:hover': {
                                color: COLOR.text.primary,
                                background: COLOR.neutral.bg,
                            },
                        }}
                    >
                        Edit
                    </Button>
                )}
            </Box>

            {meta && !editing ? <Box sx={{ mb: 1 }}>{meta}</Box> : null}

            {editing ? (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <TextField
                        multiline
                        minRows={minRows}
                        autoFocus
                        fullWidth
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        placeholder={placeholder ?? ''}
                        slotProps={{
                            htmlInput: { 'aria-label': title },
                            input: {
                                sx: {
                                    fontSize: 14,
                                    lineHeight: 1.7,
                                    color: COLOR.text.secondary,
                                    fontFamily: '"Inter", system-ui, sans-serif',
                                },
                            },
                        }}
                    />
                    <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.75 }}>
                        <Button
                            variant="outlined"
                            onClick={cancelEdit}
                            disabled={saving}
                            sx={{
                                height: 32,
                                textTransform: 'none',
                                fontFamily: '"Inter", system-ui, sans-serif',
                                fontSize: 12.5,
                            }}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="contained"
                            onClick={() => void save()}
                            disabled={saving}
                            sx={{
                                height: 32,
                                textTransform: 'none',
                                fontFamily: '"Inter", system-ui, sans-serif',
                                fontSize: 12.5,
                            }}
                        >
                            Save
                        </Button>
                    </Box>
                </Box>
            ) : body ? (
                <MarkdownPreview source={body} />
            ) : !onSave ? (
                <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>—</Typography>
            ) : (
                <Typography
                    onClick={startEdit}
                    {...keyActivate(startEdit)}
                    sx={{
                        fontSize: 13,
                        color: COLOR.text.secondary,
                        fontStyle: 'italic',
                        cursor: 'pointer',
                        '&:hover': { color: COLOR.text.secondary },
                    }}
                >
                    {emptyHint ?? 'Click to add…'}
                </Typography>
            )}
        </Box>
    );
}
