// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState, memo } from 'react';
import Box from '@mui/material/Box';
import type { IGuardrailScript } from '@atlas/shared';
import {
    useGuardrailScripts,
    useCreateGuardrailScript,
    useUpdateGuardrailScript,
    useDeleteGuardrailScript,
} from '../../hooks/useGuardrails.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';
import { RetryAlert } from '../../components/ApiErrorAlert.js';
import { ScriptModal, type ScriptModalValues } from '../../components/ScriptModal.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';

import { SspartText, SspartStack, SspartPressable } from '@sspart/ui/layout';

// Phase 1.5b — Atlas-level Scripts tab. Scripts are independent of
// Articles: this tab shows a flat list of script cards (name +
// description only — no body preview to keep render cheap), an
// "Add script" button, and a shared modal for create/edit. Click any
// card to open the modal in edit mode.

const ScriptCard = memo(function ScriptCard({
    script,
    onClick,
}: {
    script: IGuardrailScript;
    onClick: () => void;
}) {
    return (
        <SspartPressable
            onClick={onClick}
            sx={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'flex-start',
                width: '100%',
                textAlign: 'left',
                gap: 1,
                p: 1.25,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: 2,
                cursor: 'pointer',
                bgcolor: COLOR.bg.elevated,
                transition: 'border-color 120ms ease, background 120ms ease',
                '&:hover': {
                    borderColor: COLOR.brand.mark,
                    bgcolor: 'rgba(0,122,201,.04)',
                },
            }}
        >
            <Box
                sx={{
                    width: 32,
                    height: 32,
                    borderRadius: '8px',
                    bgcolor: COLOR.neutral.bg,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                }}
            >
                <SspartIcon
                    name='terminal'
                    size={18}
                    style={{
                        color: COLOR.text.secondary
                    }} />
            </Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
                <SspartText weight={600}>
                    {script.name}
                </SspartText>
                <SspartText
                    variant='caption'
                    tone='secondary'
                    mono
                    as='p'
                    sx={{
                        mt: 0.125
                    }}>
                    check-{script.id}.sh
                </SspartText>
                {script.description ? (
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        as='p'
                        sx={{
                            mt: 0.25,
                            overflow: 'hidden',
                            display: '-webkit-box',
                            WebkitBoxOrient: 'vertical',
                            WebkitLineClamp: 2
                        }}>
                        {script.description}
                    </SspartText>
                ) : null}
            </Box>
        </SspartPressable>
    );
});

export function GuardrailScriptsTab() {
    const { data: scripts = [], isLoading, isError, error, refetch } = useGuardrailScripts();
    const create = useCreateGuardrailScript();
    const update = useUpdateGuardrailScript();
    const del = useDeleteGuardrailScript();
    const toast = useToast();
    const [modalOpen, setModalOpen] = useState(false);
    const [editing, setEditing] = useState<ScriptModalValues | null>(null);

    function openAdd() {
        setEditing(null);
        setModalOpen(true);
    }
    function openEdit(s: IGuardrailScript) {
        setEditing({
            id: s.id,
            name: s.name,
            description: s.description,
            body_sh: s.body_sh,
            body_ps1: s.body_ps1,
        });
        setModalOpen(true);
    }
    async function handleSubmit(data: {
        id: string;
        name: string;
        description: string;
        body_sh: string;
        body_ps1: string;
    }) {
        if (editing?.id) {
            // Slug is immutable on update — strip `id` from the patch body.
            const { id: _unused, ...patch } = data;
            void _unused;
            await update.mutateAsync({ id: editing.id, patch });
            toast.show({ message: 'Script updated' });
        } else {
            await create.mutateAsync(data);
            toast.show({ message: 'Script added' });
        }
    }
    async function handleDelete(id: string) {
        await del.mutateAsync(id);
        toast.show({ message: 'Script deleted' });
    }

    return (
        <Box>
            <SspartStack
                direction={{ xs: 'column', sm: 'row' }}
                sx={{
                    alignItems: { xs: 'stretch', sm: 'center' },
                    justifyContent: 'space-between',
                    gap: { xs: 0.75, sm: 1 },
                    mb: 1.5,
                }}
            >
                <SspartText variant='body3' tone='secondary'>
                    Shell scripts the reviewer runs as machine-verified evidence checks.{' '}
                    {scripts.length} {scripts.length === 1 ? 'script' : 'scripts'} configured.
                </SspartText>
                <Box
                    sx={{
                        alignSelf: { xs: 'flex-end', sm: 'auto' },
                        flexShrink: 0
                    }}>
                    <SspartButton onClick={openAdd} icon='plus'>
                        Add script
                    </SspartButton>
                </Box>
            </SspartStack>
            {isError ? (
                <RetryAlert
                    error={error}
                    label="Could not load scripts"
                    onRetry={() => void refetch()}
                />
            ) : isLoading ? (
                <SspartText variant='caption' tone='secondary' as='p'>
                    Loading…
                </SspartText>
            ) : scripts.length === 0 ? (
                <Box
                    sx={{
                        border: `1px dashed ${COLOR.border.base}`,
                        borderRadius: 2,
                        p: 2.5,
                        textAlign: 'center',
                        color: 'text.secondary',
                    }}
                >
                    <SspartText
                        variant='h6'
                        sx={{
                            mb: 0.5
                        }}
                        tone='secondary'>
                        No scripts yet
                    </SspartText>
                    <SspartText
                        variant='caption'
                        as='p'
                        sx={{
                            mb: 1
                        }}
                        tone='secondary'>
                        Add a shell script the reviewer will run to verify compliance. Each script
                        needs a paired bash + PowerShell body.
                    </SspartText>
                    <SspartButton tone='neutral' variant='outline' onClick={openAdd} icon='plus'>
                        Add first script
                    </SspartButton>
                </Box>
            ) : (
                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
                        gap: 1,
                    }}
                >
                    {scripts.map((s) => (
                        <ScriptCard key={s.id} script={s} onClick={() => openEdit(s)} />
                    ))}
                </Box>
            )}
            <ScriptModal
                open={modalOpen}
                editing={editing}
                onClose={() => setModalOpen(false)}
                onSubmit={handleSubmit}
                onDelete={handleDelete}
            />
        </Box>
    );
}
