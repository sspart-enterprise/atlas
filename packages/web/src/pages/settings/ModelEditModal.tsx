// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import type { ICliModel, AgentCli } from '@atlas/shared';
import { useCreateCliModel, useUpdateCliModel } from '../../hooks/useCliModels.js';
import { useToast } from '../../hooks/useToast.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartDialog } from '@sspart/ui/overlays';
import { SspartTextField } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

// Example of each CLI's naming convention — Claude uses hyphens, Copilot dots,
// Ollama `name:tag`. The placeholder is the only hint the Owner gets about the
// shape the CLI expects, so keep one per CLI.
const MODEL_NAME_PLACEHOLDER: Record<AgentCli, string> = {
    claude: 'claude-opus-5-5…',
    copilot: 'gpt-5.5…',
    ollama: 'qwen3.5 or gpt-oss:120b-cloud…',
    codex: 'gpt-5.3-codex…',
    gemini: 'gemini-2.5-pro…',
    opencode: 'ollama/qwen2.5:7b or anthropic/claude-sonnet-5…',
};

interface Props {
    open: boolean;
    onClose: () => void;
    cli: AgentCli;
    cliLabel: string;
    /** When set: edit mode (prefilled); when null: add mode. */
    model: ICliModel | null;
}

export function ModelEditModal({ open, onClose, cli, cliLabel, model }: Props) {
    const create = useCreateCliModel();
    const update = useUpdateCliModel();
    const toast = useToast();
    const [name, setName] = useState('');
    const [note, setNote] = useState('');

    useEffect(() => {
        if (!open) return;
        setName(model?.model_name ?? '');
        setNote(model?.note ?? '');
    }, [open, model]);

    const isEdit = model !== null;
    const pending = create.isPending || update.isPending;

    function submit() {
        const trimmedName = name.trim();
        if (!trimmedName) return;
        const trimmedNote = note.trim() || null;
        if (isEdit && model) {
            // Update note only — model_name is not editable; remove + add to rename.
            update.mutate(
                { id: model.id, note: trimmedNote },
                {
                    onSuccess: () => {
                        toast.show({ message: 'Note updated', detail: model.model_name });
                        onClose();
                    },
                    onError: (err) => {
                        toast.show({
                            message: 'Could not save note',
                            detail: err instanceof Error ? err.message : String(err),
                        });
                    },
                }
            );
        } else {
            create.mutate(
                { cli, model_name: trimmedName, note: trimmedNote },
                {
                    onSuccess: () => {
                        toast.show({ message: 'Model added to registry', detail: trimmedName });
                        onClose();
                    },
                    onError: (err) => {
                        toast.show({
                            message: 'Could not add model',
                            detail: err instanceof Error ? err.message : String(err),
                        });
                    },
                }
            );
        }
    }

    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            title={isEdit ? 'Edit model' : 'Add model'}
            description={cliLabel}
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose} disabled={pending}>
                    Cancel
                </SspartButton>
                <SspartButton
                    onClick={submit}
                    disabled={pending || (!isEdit && !name.trim())}>
                    {pending ? 'Saving…' : isEdit ? 'Save' : 'Add model'}
                </SspartButton>
            </>}>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                <Box>
                    <SspartText
                        variant='body3'
                        weight={600}
                        sx={{
                            mb: 0.5
                        }}>
                        Model name
                    </SspartText>
                    <SspartTextField
                        value={name}
                        disabled={isEdit}
                        placeholder={MODEL_NAME_PLACEHOLDER[cli]}
                        hint={isEdit
                            ? 'Model name is locked. Remove and add again to rename.'
                            : undefined}
                        onChange={setName}
                        aria-label='Model name'
                        mono />
                </Box>
                <Box>
                    <SspartText
                        variant='body3'
                        weight={600}
                        sx={{
                            mb: 0.5
                        }}>
                        Note
                    </SspartText>
                    <SspartTextField
                        value={note}
                        placeholder="Optional — e.g. 'Best for plans'"
                        multiline
                        minRows={2}
                        maxRows={4}
                        onChange={setNote}
                        aria-label='Note' />
                </Box>
            </Box>
        </SspartDialog>
    );
}
