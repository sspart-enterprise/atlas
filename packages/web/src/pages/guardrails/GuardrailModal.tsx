import { useEffect, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import IconButton from '@mui/material/IconButton';
import Alert from '@mui/material/Alert';
import CloseRounded from '@mui/icons-material/CloseRounded';
import AddRounded from '@mui/icons-material/AddRounded';
import DeleteOutline from '@mui/icons-material/DeleteOutlined';
import LockOutlined from '@mui/icons-material/LockOutlined';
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
import { FormHeading } from '../../components/FormHeading.js';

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
        <Dialog
            open={open}
            onClose={onClose}
            maxWidth="sm"
            fullWidth
            aria-labelledby="guardrail-modal-title"
            slotProps={{
                paper: {
                    sx: {
                        borderRadius: '14px',
                        bgcolor: COLOR.bg.elevated,
                        boxShadow: '0 24px 48px rgba(0,0,0,.18)',
                        m: 1,
                    },
                },
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, p: 2.5, pb: 0 }}>
                <Box
                    sx={{
                        width: 36,
                        height: 36,
                        borderRadius: '10px',
                        bgcolor: COLOR.neutral.bg,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}
                >
                    <LockOutlined sx={{ fontSize: 18, color: COLOR.brand.fg }} />
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Box id="guardrail-modal-title">
                        <FormHeading>{editing ? 'Edit rule' : 'Add rule'}</FormHeading>
                    </Box>
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.25 }}>
                        Merged into every agent prompt on the next run.
                    </Typography>
                </Box>
                <IconButton onClick={onClose} size="small" disabled={submitting} aria-label="Close">
                    <CloseRounded sx={{ color: COLOR.text.secondary }} />
                </IconButton>
            </Box>

            <Box sx={{ p: 2.5, pt: 2 }}>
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
                                <Box
                                    component="span"
                                    className="material-symbols-rounded"
                                    aria-hidden="true"
                                    sx={{ fontSize: 14 }}
                                >
                                    {meta.icon}
                                </Box>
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
                    <Alert
                        severity="error"
                        sx={{ mt: 1, fontSize: 12, '& .MuiAlert-message': { fontSize: 12 } }}
                    >
                        {error}
                    </Alert>
                )}
            </Box>

            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 1,
                    px: 2.5,
                    py: 1.5,
                    borderTop: `1px solid ${COLOR.border.base}`,
                    bgcolor: COLOR.bg.elevated,
                }}
            >
                {editing && onDelete ? (
                    <IconButton
                        onClick={() => setConfirmDeleteOpen(true)}
                        disabled={submitting}
                        aria-label="Delete rule"
                        sx={{ color: COLOR.error.fg }}
                    >
                        <DeleteOutline sx={{ fontSize: 18 }} />
                    </IconButton>
                ) : (
                    <Box />
                )}
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <Button
                        onClick={onClose}
                        disabled={submitting}
                        sx={{ textTransform: 'none', color: COLOR.text.secondary }}
                    >
                        Cancel
                    </Button>
                    <Button
                        variant="contained"
                        color="success"
                        startIcon={editing ? undefined : <AddRounded sx={{ fontSize: 16 }} />}
                        onClick={() => void handleSubmit()}
                        disabled={submitting || !ruleText.trim()}
                        sx={{ textTransform: 'none', fontWeight: 600 }}
                    >
                        {editing ? 'Save changes' : 'Add rule'}
                    </Button>
                </Box>
            </Box>

            <Dialog
                open={confirmDeleteOpen}
                onClose={() => setConfirmDeleteOpen(false)}
                maxWidth="xs"
                fullWidth
                slotProps={{
                    paper: { sx: { borderRadius: '12px', m: 1 } },
                }}
            >
                <DialogTitle sx={{ fontSize: 16, fontWeight: 600 }}>Delete this rule?</DialogTitle>
                <DialogContent>
                    <Typography
                        sx={{ fontSize: 13, color: COLOR.text.secondary, lineHeight: 1.6 }}
                    >
                        Removes this rule from{' '}
                        <Box component="span" sx={{ fontWeight: 600 }}>
                            {editing && GUARDRAIL_CATEGORY_META[editing.category].label}
                        </Box>
                        . Agents won&apos;t see it on their next run. You can re-add it later.
                    </Typography>
                </DialogContent>
                <DialogActions sx={{ px: 1.5, py: 1.25 }}>
                    <Button
                        onClick={() => setConfirmDeleteOpen(false)}
                        sx={{ textTransform: 'none', color: COLOR.text.secondary }}
                    >
                        Cancel
                    </Button>
                    <Button
                        variant="contained"
                        color="error"
                        onClick={() => void handleDelete()}
                        disabled={submitting}
                        sx={{ textTransform: 'none', fontWeight: 600 }}
                    >
                        Delete
                    </Button>
                </DialogActions>
            </Dialog>
        </Dialog>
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
