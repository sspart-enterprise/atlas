// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import {
    GUARDRAIL_CATEGORIES,
    GUARDRAIL_CATEGORY_META,
    GUARDRAIL_SEVERITIES,
    GUARDRAIL_SEVERITY_META,
    type GuardrailCategory,
    type GuardrailSeverity,
    type IGuardrailRule,
} from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { GuardrailSeverityChip } from './GuardrailSeverityChip.js';
import { SspartIcon } from '@sspart/ui/icon';
import { iconFor } from '../../theme/icons.js';

import { SspartButton, SspartIconButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

import { SspartDialog } from '@sspart/ui/overlays';

import { SspartTextField } from '@sspart/ui/inputs';

import { SspartText, SspartPressable } from '@sspart/ui/layout';

interface Props {
    open: boolean;
    initialCategory: GuardrailCategory;
    editing: IGuardrailRule | null; // null = add mode
    onClose: () => void;
    onSubmit: (data: {
        category: GuardrailCategory;
        rule_text: string;
        detail: string | null;
        severity: GuardrailSeverity;
    }) => Promise<void> | void;
    onDelete?: (rule: IGuardrailRule) => Promise<void> | void;
}

export function GuardrailModal({
    open,
    initialCategory,
    editing,
    onClose,
    onSubmit,
    onDelete,
}: Props) {
    const [category, setCategory] = useState<GuardrailCategory>(initialCategory);
    const [ruleText, setRuleText] = useState('');
    const [detail, setDetail] = useState('');
    const [severity, setSeverity] = useState<GuardrailSeverity>('block');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

    useEffect(() => {
        if (!open) return;
        if (editing) {
            setCategory(editing.category);
            setRuleText(editing.rule_text);
            setDetail(editing.detail ?? '');
            setSeverity(editing.severity);
        } else {
            setCategory(initialCategory);
            setRuleText('');
            setDetail('');
            setSeverity('block');
        }
        setError(null);
    }, [open, editing, initialCategory]);

    async function handleSubmit() {
        if (!ruleText.trim()) {
            setError('Rule text is required.');
            return;
        }
        setSubmitting(true);
        setError(null);
        try {
            await onSubmit({
                category,
                rule_text: ruleText.trim(),
                detail: detail.trim() ? detail.trim() : null,
                severity,
            });
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setSubmitting(false);
        }
    }

    async function handleDelete() {
        if (!editing || !onDelete) return;
        setConfirmDeleteOpen(false);
        setSubmitting(true);
        try {
            await onDelete(editing);
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            icon="lock"
            title={editing ? 'Edit rule' : 'Add rule'}
            description="Merged into every agent prompt on the next run."
            dividers
            actions={<>
                {editing && onDelete && (
                    <Box sx={{ mr: 'auto' }}><SspartIconButton
                        icon='trash'
                        label="Delete rule"
                        tone='error'
                        onClick={() => setConfirmDeleteOpen(true)}
                        disabled={submitting} /></Box>
                )}
                <SspartButton tone='neutral' variant='ghost' onClick={onClose} disabled={submitting}>
                        Cancel
                    </SspartButton>
                    <SspartButton
                        {...(editing ? {} : { icon: 'plus' as const })}
                        onClick={() => void handleSubmit()}
                        disabled={submitting || !ruleText.trim()}>
                        {editing ? 'Save changes' : 'Add rule'}
                    </SspartButton>
            </>}
        >
            <SectionLabel>Category</SectionLabel>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mb: 2 }}>
                {GUARDRAIL_CATEGORIES.map((cat) => {
                    const meta = GUARDRAIL_CATEGORY_META[cat];
                    const selected = cat === category;
                    return (
                        <SspartPressable
                            key={cat}
                            aria-pressed={selected}
                            onClick={() => setCategory(cat)}
                            sx={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 0.75,
                                px: 1,
                                py: 0.625,
                                borderRadius: '8px',
                                border: `1px solid ${selected ? COLOR.text.primary : COLOR.border.base}`,
                                bgcolor: selected ? COLOR.text.primary : COLOR.bg.elevated,
                                color: selected ? COLOR.text.inverse : COLOR.text.primary,
                                cursor: 'pointer',
                                transition: 'all 120ms ease',
                                '&:hover': {
                                    borderColor: selected
                                        ? COLOR.text.primary
                                        : COLOR.border.control,
                                },
                            }}
                        >
                            <SspartIcon name={iconFor(meta.icon)} size={14} />
                            <SspartText
                                variant='caption'
                                weight={500}
                                as='p'
                                sx={{
                                    color: 'inherit'
                                }}>
                                {meta.label}
                            </SspartText>
                        </SspartPressable>
                    );
                })}
            </Box>

            <Box sx={{ mb: 2 }}>
                <SspartTextField
                    required
                    label="Rule"
                    value={ruleText}
                    placeholder="Never run database migrations on production branches."
                    hint="Wrap commands or env names in backticks for monospace."
                    onChange={setRuleText} />
            </Box>

            <Box sx={{ mb: 2 }}>
                <SspartTextField
                    multiline
                    minRows={2}
                    maxRows={4}
                    label="Detail"
                    value={detail}
                    placeholder="One-line context, exception, or where the check fires."
                    hint="Optional"
                    onChange={setDetail} />
            </Box>

            <SectionLabel>Severity</SectionLabel>
            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' },
                    gap: 1,
                    mb: 1,
                }}
            >
                {GUARDRAIL_SEVERITIES.map((sev) => {
                    const selected = severity === sev;
                    return (
                        <SspartPressable
                            key={sev}
                            aria-pressed={selected}
                            onClick={() => setSeverity(sev)}
                            sx={{
                                display: 'block',
                                textAlign: 'left',
                                border: `2px solid ${selected ? COLOR.text.primary : COLOR.border.base}`,
                                borderRadius: '10px',
                                p: 1.25,
                                cursor: 'pointer',
                                bgcolor: selected ? COLOR.neutral.bg : COLOR.bg.elevated,
                                transition: 'all 120ms ease',
                            }}
                        >
                            <GuardrailSeverityChip severity={sev} />
                            <SspartText
                                variant='caption'
                                tone='secondary'
                                as='p'
                                sx={{
                                    mt: 0.5
                                }}>
                                {GUARDRAIL_SEVERITY_META[sev].description}
                            </SspartText>
                        </SspartPressable>
                    );
                })}
            </Box>

            {error && (
                <Box
                    sx={{
                        mt: 1
                    }}>
                    <SspartAlert tone="error">
                        {error}
                    </SspartAlert>
                </Box>
            )}

            <SspartDialog
                open={confirmDeleteOpen}
                onClose={() => setConfirmDeleteOpen(false)}
                title='Delete this rule?'
                size="xs"
                actions={<>
                    <SspartButton
                        tone='neutral'
                        variant='ghost'
                        onClick={() => setConfirmDeleteOpen(false)}>
                        Cancel
                    </SspartButton>
                    <SspartButton tone='error' onClick={() => void handleDelete()} disabled={submitting}>
                        Delete
                    </SspartButton>
                </>}>
                <SspartText variant='body3' tone='secondary'>
                    Removes this rule from{' '}
                    <Box component="span" sx={{ fontWeight: 600 }}>
                        {editing && GUARDRAIL_CATEGORY_META[editing.category].label}
                    </Box>
                    . Agents won&apos;t see it on their next run. You can re-add it later.
                </SspartText>
            </SspartDialog>
        </SspartDialog>
    );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
    return (
        <SspartText
            variant='caption2'
            tone='secondary'
            weight={600}
            as='p'
            sx={{
                mb: 0.75
            }}>
            {children}
        </SspartText>
    );
}
