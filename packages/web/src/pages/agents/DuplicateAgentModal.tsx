import { useEffect, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import IconButton from '@mui/material/IconButton';
import Alert from '@mui/material/Alert';
import CircularProgress from '@mui/material/CircularProgress';
import CloseRounded from '@mui/icons-material/CloseRounded';
import ContentCopyRounded from '@mui/icons-material/ContentCopyRounded';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutlined';
import ErrorOutline from '@mui/icons-material/ErrorOutlined';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { IAgent } from '@atlas/shared';
import { api } from '../../api/api.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { CATEGORY_LABEL, getAgentView } from './agentViewModel.js';
import { FormHeading } from '../../components/FormHeading.js';

const MONO = font.mono;

interface Props {
    open: boolean;
    agent: IAgent | null;
    existingIds: string[];
    onClose: () => void;
}

type View = 'confirm' | 'submitting' | 'success' | 'error';

function hexToRgba(hex: string, alpha: number): string {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.replace('#', ''));
    if (!m || !m[1] || !m[2] || !m[3]) return hex;
    return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${alpha})`;
}

function suggestNewName(name: string, taken: Set<string>): string {
    const base = name.replace(/\s+\(copy(?:\s+\d+)?\)$/i, '').trim();
    let i = 1;
    let candidate = `${base} (copy)`;
    while (taken.has(candidate.toLowerCase())) {
        i += 1;
        candidate = `${base} (copy ${i})`;
    }
    return candidate;
}

function suggestNewId(originalId: string, taken: Set<string>): string {
    const base = originalId.replace(/-(copy(?:-\d+)?)$/i, '');
    let i = 1;
    let candidate = `${base}-copy`;
    while (taken.has(candidate)) {
        i += 1;
        candidate = `${base}-copy-${i}`;
    }
    return candidate;
}

export function DuplicateAgentModal({ open, agent, existingIds, onClose }: Props) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const toast = useToast();

    const [view, setView] = useState<View>('confirm');
    const [name, setName] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [createdId, setCreatedId] = useState<string | null>(null);

    useEffect(() => {
        if (!open) {
            setView('confirm');
            setError(null);
            setCreatedId(null);
            return;
        }
        if (agent) {
            const takenNames = new Set(existingIds.map((id) => id.toLowerCase()));
            const seedNames = new Set<string>(); // names handled at API by uniqueness if any
            setName(suggestNewName(agent.name, new Set([...takenNames, ...seedNames])));
        }
    }, [open, agent, existingIds]);

    if (!agent) return null;

    const view_ = getAgentView(agent);
    const trimmedName = name.trim();
    const takenIds = new Set(existingIds);
    const newId = suggestNewId(agent.id, takenIds);
    const canSubmit = trimmedName.length > 0 && view === 'confirm';

    async function handleSubmit() {
        if (!agent) return;
        setError(null);
        setView('submitting');
        try {
            const created = await api.agents.create({
                id: newId,
                name: trimmedName,
                category: agent.category,
                cli: agent.cli,
                model: agent.model,
                framework: agent.framework,
                prompt_md: agent.prompt_md,
                prompt_version: 1,
                status: 'inactive',
                accent_color: agent.accent_color,
                sort_order: existingIds.length + 1,
            });
            setCreatedId(created.id);
            await queryClient.invalidateQueries({ queryKey: ['agents'] });
            setView('success');
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not duplicate agent');
            setView('error');
        }
    }

    function handleOpenCopy() {
        if (!createdId) return;
        toast.show({ message: 'Opening duplicate' });
        onClose();
        navigate(`/agents/${createdId}`);
    }

    return (
        <Dialog
            aria-labelledby="duplicate-agent-title"
            open={open}
            onClose={view === 'submitting' ? undefined : onClose}
            maxWidth="sm"
            fullWidth
            slotProps={{
                paper: {
                    sx: {
                        borderRadius: '14px',
                        bgcolor: COLOR.bg.elevated,
                        boxShadow: '0 24px 48px rgba(0,0,0,.18)',
                        m: { xs: 1, sm: 2 },
                        maxHeight: { xs: 'calc(100% - 32px)', sm: 'calc(100% - 64px)' },
                    },
                },
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, p: 2, pb: 0 }}>
                <Box
                    sx={{
                        width: 36,
                        height: 36,
                        borderRadius: '10px',
                        bgcolor:
                            view === 'success'
                                ? 'rgba(49,171,70,.12)'
                                : view === 'error'
                                  ? 'rgba(220,38,38,.10)'
                                  : 'rgba(0,122,201,.12)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}
                >
                    {view === 'success' ? (
                        <CheckCircleOutline sx={{ color: COLOR.brand.fg, fontSize: 22 }} />
                    ) : view === 'error' ? (
                        <ErrorOutline sx={{ color: COLOR.error.fg, fontSize: 22 }} />
                    ) : (
                        <ContentCopyRounded sx={{ color: COLOR.brand.fg, fontSize: 20 }} />
                    )}
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <FormHeading id="duplicate-agent-title">
                        {view === 'confirm' && 'Duplicate agent?'}
                        {view === 'submitting' && 'Duplicating agent…'}
                        {view === 'success' && 'Agent duplicated'}
                        {view === 'error' && 'Duplicate failed'}
                    </FormHeading>
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.25 }}>
                        {view === 'confirm' &&
                            'A new agent will be created with the same prompt, model, and configuration. You can rename it before saving.'}
                        {view === 'submitting' && 'Creating the new agent in the registry.'}
                        {view === 'success' &&
                            "The duplicate was created in Paused state so it doesn't pick up work until you review it."}
                        {view === 'error' && 'The server rejected the duplicate request.'}
                    </Typography>
                </Box>
                {view !== 'submitting' && (
                    <IconButton onClick={onClose} size="small" aria-label="Close">
                        <CloseRounded sx={{ color: COLOR.text.secondary }} />
                    </IconButton>
                )}
            </Box>

            <Box sx={{ p: 2, pt: 1.5 }}>
                <Box
                    sx={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 1,
                        p: 1.25,
                        bgcolor: hexToRgba(agent.accent_color, 0.06),
                        border: `1px solid ${hexToRgba(agent.accent_color, 0.2)}`,
                        borderRadius: '10px',
                        mb: view === 'confirm' ? 1.5 : 0,
                    }}
                >
                    <Box
                        sx={{
                            width: 36,
                            height: 36,
                            borderRadius: '8px',
                            background: hexToRgba(agent.accent_color, 0.18),
                            border: `1px solid ${hexToRgba(agent.accent_color, 0.3)}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                        }}
                    >
                        <Box
                            component="span"
                            className="material-symbols-rounded"
                            aria-hidden="true"
                            sx={{ fontSize: 20, color: agent.accent_color }}
                        >
                            {view_.glyph}
                        </Box>
                    </Box>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Box
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 0.75,
                                flexWrap: 'wrap',
                            }}
                        >
                            <Typography
                                sx={{
                                    fontSize: 13.5,
                                    fontWeight: 600,
                                    color: COLOR.text.primary,
                                }}
                            >
                                {agent.name}
                            </Typography>
                            <Box
                                sx={{
                                    fontFamily: MONO,
                                    fontSize: 10,
                                    fontWeight: 600,
                                    px: 0.5,
                                    py: 0.125,
                                    bgcolor: COLOR.neutral.bg,
                                    color: COLOR.text.secondary,
                                    borderRadius: '4px',
                                }}
                            >
                                {CATEGORY_LABEL[agent.category]}
                            </Box>
                        </Box>
                        <Typography
                            sx={{
                                fontFamily: MONO,
                                fontSize: 11,
                                color: COLOR.text.secondary,
                                mt: 0.25,
                            }}
                        >
                            {agent.cli} · {agent.model} · {agent.effort} effort · prompt v
                            {agent.prompt_version}
                        </Typography>
                    </Box>
                </Box>

                {view === 'confirm' && (
                    <>
                        <Typography
                            sx={{
                                fontSize: 10,
                                fontWeight: 600,
                                color: COLOR.text.secondary,
                                mb: 0.75
                            }}
                        >
                            New agent name
                        </Typography>
                        <TextField
                            slotProps={{ htmlInput: { 'aria-label': 'New agent name' } }}
                            fullWidth
                            size="small"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            autoFocus
                            sx={{
                                '& .MuiOutlinedInput-root': { fontSize: 13.5 },
                                mb: 0.75,
                            }}
                        />
                        <Box
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                p: 1,
                                borderRadius: '8px',
                                bgcolor: COLOR.neutral.bg,
                                mb: 0.5,
                            }}
                        >
                            <Box>
                                <Typography
                                    sx={{ fontSize: 11, color: COLOR.text.secondary, mb: 0.125 }}
                                >
                                    New slug
                                </Typography>
                                <Typography
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 12.5,
                                        fontWeight: 500,
                                        color: COLOR.text.primary,
                                    }}
                                >
                                    {newId.replace(/^agent-/, '')}
                                </Typography>
                            </Box>
                            <Box
                                sx={{
                                    px: 0.75,
                                    py: 0.25,
                                    bgcolor: COLOR.neutral.bg,
                                    color: COLOR.text.secondary,
                                    fontSize: 10.5,
                                    fontWeight: 600,
                                    borderRadius: '4px'
                                }}
                            >
                                Created paused
                            </Box>
                        </Box>

                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mt: 1.25 }}>
                            {['Prompt history starts fresh', 'Allowed tools start empty'].map(
                                (t) => (
                                    <Box
                                        key={t}
                                        sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}
                                    >
                                        <Box
                                            component="span"
                                            className="material-symbols-rounded"
                                            aria-hidden="true"
                                            sx={{ fontSize: 14, color: COLOR.text.secondary }}
                                        >
                                            radio_button_unchecked
                                        </Box>
                                        <Typography
                                            sx={{ fontSize: 12, color: COLOR.text.secondary }}
                                        >
                                            {t}
                                        </Typography>
                                    </Box>
                                )
                            )}
                        </Box>

                        <Box sx={{ mt: 2, display: 'flex', justifyContent: 'flex-end', gap: 0.75 }}>
                            <Button
                                onClick={onClose}
                                sx={{ textTransform: 'none', color: COLOR.text.secondary }}
                            >
                                Cancel
                            </Button>
                            <Button
                                variant="contained"
                                onClick={() => {
                                    void handleSubmit();
                                }}
                                disabled={!canSubmit}
                                startIcon={<ContentCopyRounded sx={{ fontSize: 18 }} />}
                                sx={{
                                    textTransform: 'none',
                                    fontWeight: 600,
                                    bgcolor: COLOR.brand.fill,
                                    '&:hover': { bgcolor: COLOR.brand.fill },
                                }}
                            >
                                Duplicate agent
                            </Button>
                        </Box>
                    </>
                )}

                {view === 'submitting' && (
                    <Box
                        sx={{
                            mt: 2,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            py: 2,
                        }}
                    >
                        <CircularProgress
                            size={24}
                            sx={{ color: COLOR.brand.fg, mr: 1 }}
                        />
                        <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                            Creating{' '}
                            <Box component="span" sx={{ fontFamily: MONO, fontWeight: 600 }}>
                                {trimmedName}
                            </Box>
                            …
                        </Typography>
                    </Box>
                )}

                {view === 'success' && (
                    <Box sx={{ mt: 1.5 }}>
                        <Alert
                            icon={<CheckCircleOutline sx={{ color: COLOR.brand.fg }} />}
                            sx={{
                                bgcolor: 'rgba(49,171,70,.08)',
                                color: COLOR.text.primary,
                                '& .MuiAlert-message': { fontSize: 13 },
                            }}
                        >
                            <strong>{trimmedName}</strong> is ready.
                            <Box sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.25 }}>
                                It starts paused — review the prompt and checklist, then flip status
                                to Active.
                            </Box>
                        </Alert>
                        <Box sx={{ mt: 1.5, display: 'flex', justifyContent: 'flex-end', gap: 0.75 }}>
                            <Button
                                onClick={onClose}
                                sx={{ textTransform: 'none', color: COLOR.text.secondary }}
                            >
                                Stay here
                            </Button>
                            <Button
                                variant="contained"
                                onClick={handleOpenCopy}
                                sx={{
                                    textTransform: 'none',
                                    fontWeight: 600,
                                    bgcolor: COLOR.brand.fill,
                                    '&:hover': { bgcolor: COLOR.brand.fill },
                                }}
                            >
                                Open duplicate →
                            </Button>
                        </Box>
                    </Box>
                )}

                {view === 'error' && (
                    <Box sx={{ mt: 1.5 }}>
                        <Alert
                            severity="error"
                            icon={<ErrorOutline sx={{ color: COLOR.error.fg }} />}
                            sx={{
                                bgcolor: 'rgba(220,38,38,.06)',
                                color: COLOR.text.primary,
                                '& .MuiAlert-message': { fontSize: 13 },
                            }}
                        >
                            <strong>Could not duplicate</strong>
                            <Box sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.25 }}>
                                {error ?? 'The server rejected the request.'}
                            </Box>
                        </Alert>
                        <Box sx={{ mt: 1.5, display: 'flex', justifyContent: 'flex-end', gap: 0.75 }}>
                            <Button
                                onClick={onClose}
                                sx={{ textTransform: 'none', color: COLOR.text.secondary }}
                            >
                                Close
                            </Button>
                            <Button
                                variant="contained"
                                onClick={() => setView('confirm')}
                                sx={{
                                    textTransform: 'none',
                                    fontWeight: 600,
                                    bgcolor: COLOR.brand.fill,
                                    '&:hover': { bgcolor: COLOR.brand.fill },
                                }}
                            >
                                Try again
                            </Button>
                        </Box>
                    </Box>
                )}
            </Box>
        </Dialog>
    );
}
