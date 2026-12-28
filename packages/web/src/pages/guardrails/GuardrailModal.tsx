import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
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
                        tone='success'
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
                            <ButtonBase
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
                                <Typography
                                    sx={{ fontSize: 12, fontWeight: 500, color: 'inherit' }}
                                >
                                    {meta.label}
                                </Typography>
                            </ButtonBase>
                        );
                    })}
                </Box>

                <TextField
                    fullWidth
                    size="small"
                    required
                    label="Rule"
                    value={ruleText}
                    onChange={(e) => setRuleText(e.target.value)}
                    placeholder="Never run database migrations on production branches."
                    helperText="Wrap commands or env names in backticks for monospace."
                    sx={{ mb: 2 }}
                />

                <TextField
                    fullWidth
                    multiline
                    minRows={2}
                    maxRows={4}
                    size="small"
                    label="Detail"
                    value={detail}
                    onChange={(e) => setDetail(e.target.value)}
                    placeholder="One-line context, exception, or where the check fires."
                    helperText="Optional"
                    sx={{ mb: 2 }}
                />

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
                            <ButtonBase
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
                                <Typography
                                    sx={{
                                        fontSize: 12,
                                        color: COLOR.text.secondary,
                                        mt: 0.5,
                                        lineHeight: 1.4,
                                    }}
                                >
                                    {GUARDRAIL_SEVERITY_META[sev].description}
                                </Typography>
                            </ButtonBase>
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
                <Typography
                    sx={{ fontSize: 13, color: COLOR.text.secondary, lineHeight: 1.6 }}
                >
                    Removes this rule from{' '}
                    <Box component="span" sx={{ fontWeight: 600 }}>
                        {editing && GUARDRAIL_CATEGORY_META[editing.category].label}
                    </Box>
                    . Agents won&apos;t see it on their next run. You can re-add it later.
                </Typography>
            </SspartDialog>
        </SspartDialog>
    );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
    return (
        <Typography
            sx={{
                fontSize: 11,
                fontWeight: 600,
                color: COLOR.text.secondary,
                mb: 0.75
            }}
        >
            {children}
        </Typography>
    );
}
