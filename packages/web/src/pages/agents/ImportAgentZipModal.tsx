// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useRef, useState } from 'react';
import Box from '@mui/material/Box';
import { useQueryClient } from '@tanstack/react-query';
import type { IAgent } from '@atlas/shared';
import { api } from '../../api/api.js';
import { COLOR } from '../../theme/colors.js';
import { keyActivate } from '../../utils/keyActivate.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartTextField } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    open: boolean;
    onClose: () => void;
    onImported: (agent: IAgent) => void;
}

export function ImportAgentZipModal({ open, onClose, onImported }: Props) {
    const fileRef = useRef<HTMLInputElement>(null);
    const queryClient = useQueryClient();
    const [file, setFile] = useState<File | null>(null);
    const [agentId, setAgentId] = useState('');
    const [uploading, setUploading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** When the manifest's id (or the override) is already taken locally,
     *  the server returns 409 with a suggested alternate; the input flips
     *  into "rename" mode and the user picks a new slug. */
    const [slugTaken, setSlugTaken] = useState<{
        conflictingId: string;
        suggestedId: string;
    } | null>(null);

    const reset = () => {
        setFile(null);
        setAgentId('');
        setError(null);
        setUploading(false);
        setSlugTaken(null);
        if (fileRef.current) fileRef.current.value = '';
    };

    const handleClose = () => {
        if (uploading) return;
        reset();
        onClose();
    };

    const handleSubmit = async () => {
        // Defensive guard only — the Import button's disabled={!file || uploading}
        // means handleSubmit can never fire while file is null.
        /* v8 ignore next */
        if (!file) return;
        setUploading(true);
        setError(null);
        try {
            const opts: { agent_id?: string } = {};
            if (agentId.trim()) opts.agent_id = agentId.trim();
            const agent = await api.agents.importZip(file, opts);
            await queryClient.invalidateQueries({ queryKey: ['agents'] });
            await queryClient.invalidateQueries({ queryKey: ['marketplace'] });
            onImported(agent);
            reset();
        } catch (err) {
            const details = (
                err as { details?: { conflicting_id?: string; suggested_id?: string } }
            )?.details;
            if (details?.conflicting_id && details?.suggested_id) {
                setSlugTaken({
                    conflictingId: details.conflicting_id,
                    suggestedId: details.suggested_id,
                });
                setAgentId(details.suggested_id);
            } else {
                setError(err instanceof Error ? err.message : 'Import failed');
            }
        } finally {
            setUploading(false);
        }
    };

    return (
        <SspartDialog
            open={open}
            onClose={handleClose}
            title='Import agent from zip'
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={handleClose} disabled={uploading}>
                    Cancel
                </SspartButton>
                <SspartButton onClick={handleSubmit} disabled={!file || uploading}>
                    {uploading ? 'Importing…' : slugTaken ? 'Import at new slug' : 'Import'}
                </SspartButton>
            </>}>
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    mb: 1.5
                }}>
                Upload an agent bundle (manifest.json + prompt.md + memory.md +
                checklists.json). The imported agent is fully owned locally — no link to the
                marketplace, no upgrade tracking.
            </SspartText>
            <Box
                onClick={() => fileRef.current?.click()}
                {...keyActivate(() => fileRef.current?.click())}
                sx={{
                    border: `2px dashed ${COLOR.border.base}`,
                    borderRadius: 2,
                    p: 2,
                    textAlign: 'center',
                    cursor: 'pointer',
                    mb: 1.5,
                    '&:hover': { borderColor: COLOR.border.strong },
                }}
            >
                <SspartIcon
                    name='upload'
                    size={36}
                    style={{
                        color: COLOR.text.secondary,
                        marginBottom: 4
                    }} />
                <SspartText variant='body3' tone='secondary'>
                    {file ? file.name : 'Click to choose a .zip file'}
                </SspartText>
            </Box>
            <input
                ref={fileRef}
                type="file"
                accept=".zip,application/zip"
                style={{ display: 'none' }}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            {slugTaken ? (
                <Box
                    sx={{
                        p: 1.25,
                        borderRadius: 1.5,
                        bgcolor: COLOR.warning.bg,
                        border: `1px solid ${COLOR.warning.text}`,
                        mb: 1,
                    }}
                >
                    <SspartText
                        variant='body3'
                        tone='warning'
                        weight={500}
                        sx={{
                            mb: 1
                        }}>
                        <code>{slugTaken.conflictingId}</code>{' '}is already in use locally. Pick a different slug — your existing agent stays untouched.</SspartText>
                    <SspartTextField label="New slug" value={agentId} autoFocus onChange={setAgentId} />
                </Box>
            ) : (
                <Box sx={{ mb: 1 }}>
                    <SspartTextField
                        label="Override slug (optional)"
                        placeholder="leave blank to use manifest.id"
                        value={agentId}
                        onChange={setAgentId} />
                </Box>
            )}
            {error && (
                <SspartText
                    variant='caption'
                    tone='error'
                    as='p'
                    sx={{
                        mt: 1
                    }}>
                    {error}
                </SspartText>
            )}
        </SspartDialog>
    );
}
