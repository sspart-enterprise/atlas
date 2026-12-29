// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState, useEffect, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { MarkdownPreview } from './MarkdownPreview.js';
import { keyActivate } from '../utils/keyActivate.js';
import { SspartButton } from '@sspart/ui/button';

import { SspartTextField } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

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
                <SspartText variant='caption2' tone='secondary' weight={600} as='h2'>
                    {title}
                </SspartText>
                {!editing && onSave && (
                    <SspartButton
                        tone='neutral'
                        variant='ghost'
                        onClick={startEdit}
                        icon='edit'
                    >
                        Edit
                    </SspartButton>
                )}
            </Box>

            {meta && !editing ? <Box sx={{ mb: 1 }}>{meta}</Box> : null}

            {editing ? (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <SspartTextField
                        multiline
                        minRows={minRows}
                        autoFocus
                        value={draft}
                        placeholder={placeholder ?? ''}
                        onChange={setDraft}
                        aria-label={title} />
                    <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.75 }}>
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            onClick={cancelEdit}
                            disabled={saving}
                        >
                            Cancel
                        </SspartButton>
                        <SspartButton onClick={() => void save()} disabled={saving}>
                            Save
                        </SspartButton>
                    </Box>
                </Box>
            ) : body ? (
                <MarkdownPreview source={body} />
            ) : !onSave ? (
                <SspartText variant='body3' tone='secondary'>—</SspartText>
            ) : (
                <SspartText
                    variant='body3'
                    tone='secondary'
                    sx={{
                        fontStyle: 'italic',
                        cursor: 'pointer',
                        '&:hover': { color: COLOR.text.secondary }
                    }}
                    onClick={startEdit}
                    {...keyActivate(startEdit)}>
                    {emptyHint ?? 'Click to add…'}
                </SspartText>
            )}
        </Box>
    );
}
