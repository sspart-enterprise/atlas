// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { ConfirmActionModal } from './ConfirmActionModal.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

import { SspartDialog } from '@sspart/ui/overlays';

import { SspartTextField } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

// Phase 1.5b — shared add/edit modal for guardrail SCRIPTS.
// Used by both Atlas-level and project-level Scripts tabs.
// Fields: name, description, body_sh, body_ps1. Both bodies are
// MANDATORY on save — the server enforces the same invariant.

export interface ScriptModalValues {
    id?: string;
    name: string;
    description: string;
    body_sh: string;
    body_ps1: string;
}

export interface ScriptModalProps {
    open: boolean;
    editing: ScriptModalValues | null; // null = add mode
    onClose: () => void;
    onSubmit: (data: {
        id: string;
        name: string;
        description: string;
        body_sh: string;
        body_ps1: string;
    }) => Promise<void> | void;
    onDelete?: (id: string) => Promise<void> | void;
    /** Project scope: workspace scripts a same-slug project script would override (add mode only). */
    slugSuggestions?: Array<{ id: string; name: string; body_sh: string; body_ps1: string }>;
}

// Mirrors CreateGuardrailScriptSchema's slug regex. Kept here as a
// local copy (rather than imported from @atlas/shared) so the modal
// can preview the validation error inline before the round-trip.
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export function ScriptModal({
    open,
    editing,
    onClose,
    onSubmit,
    onDelete,
    slugSuggestions,
}: ScriptModalProps) {
    const [id, setId] = useState('');
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [bodySh, setBodySh] = useState('');
    const [bodyPs1, setBodyPs1] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

    useEffect(() => {
        if (!open) return;
        if (editing) {
            setId(editing.id ?? '');
            setName(editing.name);
            setDescription(editing.description);
            setBodySh(editing.body_sh);
            setBodyPs1(editing.body_ps1);
        } else {
            setId('');
            setName('');
            setDescription('');
            setBodySh('');
            setBodyPs1('');
        }
        setError(null);
    }, [open, editing]);

    async function handleSubmit() {
        if (!editing && !SLUG_RE.test(id)) {
            setError(
                'Slug must be lowercase kebab-case (a-z, 0-9, hyphens); must start and end with a letter or digit.'
            );
            return;
        }
        if (!name.trim()) {
            setError('Name is required.');
            return;
        }
        if (!bodySh.trim() || !bodyPs1.trim()) {
            setError('Both .sh and .ps1 bodies are required.');
            return;
        }
        setSubmitting(true);
        setError(null);
        try {
            await onSubmit({
                id,
                name: name.trim(),
                description: description.trim(),
                body_sh: bodySh,
                body_ps1: bodyPs1,
            });
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setSubmitting(false);
        }
    }

    async function handleDelete() {
        if (!editing?.id || !onDelete) return;
        setConfirmDeleteOpen(false);
        setSubmitting(true);
        setError(null);
        try {
            await onDelete(editing.id);
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setSubmitting(false);
        }
    }

    const isEdit = !!editing?.id;

    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            title={isEdit ? 'Edit script' : 'Add script'}
            size="md"
            dividers
            actions={<>
                {isEdit && onDelete ? (
                    <SspartButton
                        tone='error'
                        variant='outline'
                        icon='trash'
                        onClick={() => setConfirmDeleteOpen(true)}
                        disabled={submitting}
                    >
                        Delete
                    </SspartButton>
                ) : (
                    <Box />
                )}
                <Box sx={{ display: 'flex', gap: 0.5 }}>
                    <SspartButton tone='neutral' variant='ghost' onClick={onClose} disabled={submitting}>
                        Cancel
                    </SspartButton>
                    <SspartButton
                        onClick={handleSubmit}
                        disabled={
                            submitting ||
                            (!isEdit && !id.trim()) ||
                            !name.trim() ||
                            !bodySh.trim() ||
                            !bodyPs1.trim()
                        }>
                        {submitting ? 'Saving…' : isEdit ? 'Save changes' : 'Add script'}
                    </SspartButton>
                </Box>
            </>}>
            {error ? (
                <Box
                    sx={{
                        mb: 1
                    }}>
                    <SspartAlert tone="error">
                        {error}
                    </SspartAlert>
                </Box>
            ) : null}
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
                <SspartTextField
                    label="Slug (id)"
                    value={id}
                    required
                    autoFocus={!isEdit}
                    disabled={submitting || isEdit}
                    hint={isEdit
                        ? 'Slug is immutable. Agent prompts reference this exact id (e.g. `check-<slug>.sh <itemId>`).'
                        : 'Lowercase kebab-case (a-z, 0-9, hyphens). Agent prompts reference this exact id (e.g. `check-<slug>.sh <itemId>`).'}
                    onChange={setId}
                    mono />
                {!isEdit && slugSuggestions ? (
                    <Box>
                        <SspartText
                            variant='caption2'
                            tone='secondary'
                            sx={{
                                display: 'block',
                                mb: 0.5
                            }}>
                            A project script with the same slug overrides the workspace script.
                            {slugSuggestions.length > 0 ? ' Override one:' : ''}
                        </SspartText>
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                            {slugSuggestions.map((s) => (
                                <SspartButton
                                    key={s.id}
                                    size="small"
                                    tone="neutral"
                                    variant={id === s.id ? 'solid' : 'outline'}
                                    disabled={submitting}
                                    onClick={() => {
                                        setId(s.id);
                                        // Start the override from the workspace script, not from blank.
                                        if (!name.trim()) setName(s.name);
                                        if (!bodySh.trim()) setBodySh(s.body_sh);
                                        if (!bodyPs1.trim()) setBodyPs1(s.body_ps1);
                                    }}
                                >
                                    {s.id}
                                </SspartButton>
                            ))}
                        </Box>
                    </Box>
                ) : null}
                <SspartTextField
                    label="Name"
                    value={name}
                    autoFocus={isEdit}
                    required
                    disabled={submitting}
                    onChange={setName} />
                <SspartTextField
                    label="Description (optional)"
                    value={description}
                    multiline
                    minRows={2}
                    maxRows={5}
                    disabled={submitting}
                    onChange={setDescription} />
                <SspartTextField
                    label=".sh body (POSIX)"
                    value={bodySh}
                    required
                    multiline
                    minRows={10}
                    maxRows={24}
                    placeholder={
                        '#!/usr/bin/env bash\nset -eu\n# exit 0 on pass, exit 1 on violation\n'
                    }
                    disabled={submitting}
                    onChange={setBodySh}
                    mono />
                <SspartTextField
                    label=".ps1 body (Windows PowerShell)"
                    value={bodyPs1}
                    required
                    multiline
                    minRows={10}
                    maxRows={24}
                    placeholder={
                        "$ErrorActionPreference = 'Stop'\n# exit 0 on pass, exit 1 on violation\n"
                    }
                    disabled={submitting}
                    onChange={setBodyPs1}
                    mono />
            </Box>
            <ConfirmActionModal
                open={confirmDeleteOpen}
                title="Delete this script?"
                body={`Removes "${editing?.name ?? ''}". Agents no longer get it from the next run.`}
                confirmLabel="Delete"
                tone="destructive"
                onConfirm={() => void handleDelete()}
                onCancel={() => setConfirmDeleteOpen(false)}
            />
        </SspartDialog>
    );
}
