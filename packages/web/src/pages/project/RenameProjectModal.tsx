import { useEffect, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import Alert from '@mui/material/Alert';
import type { IProject } from '@atlas/shared';
import { useUpdateProject } from '../../hooks/useProjects.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';

import { SspartIcon } from '@sspart/ui/icon';

import { SspartButton, SspartIconButton } from '@sspart/ui/button';

const MONO = '"JetBrains Mono", monospace';

interface Props {
    open: boolean;
    project: IProject | null;
    displayId: string;
    onClose: () => void;
}

export function RenameProjectModal({ open, project, displayId, onClose }: Props) {
    const [draft, setDraft] = useState('');
    const [error, setError] = useState<string | null>(null);
    const updateProject = useUpdateProject();
    const toast = useToast();

    useEffect(() => {
        if (open && project) {
            setDraft(project.name);
            setError(null);
        }
    }, [open, project]);

    if (!project) return null;

    const trimmed = draft.trim();
    const isUnchanged = trimmed === project.name;
    const isEmpty = trimmed.length === 0;
    const canSave = !isEmpty && !isUnchanged && !updateProject.isPending;

    async function handleSave() {
        if (!project || !canSave) return;
        setError(null);
        try {
            await updateProject.mutateAsync({ id: project.id, data: { name: trimmed } });
            toast.show({ message: `Renamed to ${trimmed}` });
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not rename project');
        }
    }

    return (
        <Dialog
            aria-labelledby="rename-project-title"
            open={open}
            onClose={updateProject.isPending ? undefined : onClose}
            maxWidth="sm"
            fullWidth
            slotProps={{
                paper: {
                    sx: {
                        borderRadius: '14px',
                        boxShadow: '0 16px 40px rgba(0,0,14,.14)',
                        // Stay a centered dialog on phones (matches NewProjectModal /
                        // ConfirmDeleteModal); fullScreen on mobile produced a
                        // page-like sheet that broke continuity with the parent UI.
                        m: { xs: 1, sm: 2 },
                        maxHeight: { xs: 'calc(100% - 32px)', sm: 'calc(100% - 64px)' },
                    },
                },
            }}
        >
            <Box sx={{ p: 0 }}>
                <Box
                    sx={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 1.25,
                        px: 2,
                        pt: 2,
                        pb: 1.5,
                    }}
                >
                    <Box
                        sx={{
                            width: 36,
                            height: 36,
                            borderRadius: '8px',
                            bgcolor: COLOR.neutral.bg,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: COLOR.text.secondary,
                        }}
                    >
                        <SspartIcon name='edit' size={20} />
                    </Box>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                            <Typography
                                id="rename-project-title"
                                sx={{
                                    fontSize: 16,
                                    fontWeight: 600,
                                    color: COLOR.text.primary,
                                }}
                            >
                                Rename project
                            </Typography>
                            <Box
                                sx={{
                                    fontFamily: MONO,
                                    fontSize: 11,
                                    color: COLOR.text.secondary,
                                    px: 0.5,
                                    py: 0.125,
                                    borderRadius: '4px',
                                    bgcolor: COLOR.neutral.bg,
                                }}
                            >
                                {displayId}
                            </Box>
                        </Box>
                        <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.5 }}>
                            Display label only. The workspace folder on disk and all git operations
                            are unaffected.
                        </Typography>
                    </Box>
                    <SspartIconButton
                        icon='x'
                        label="Close"
                        onClick={onClose}
                        size="small"
                        disabled={updateProject.isPending} />
                </Box>

                <Box sx={{ px: 2, pb: 2 }}>
                    <TextField
                        fullWidth
                        autoFocus
                        size="small"
                        label="Project name"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && canSave) {
                                e.preventDefault();
                                void handleSave();
                            }
                        }}
                        disabled={updateProject.isPending}
                        slotProps={{
                            htmlInput: { maxLength: 120 },
                        }}
                    />
                    {error && (
                        <Alert
                            severity="error"
                            sx={{
                                mt: 1,
                                py: 0.25,
                                '& .MuiAlert-message': { fontSize: 12, py: 0.25 },
                            }}
                        >
                            {error}
                        </Alert>
                    )}
                </Box>

                <Box
                    sx={{
                        display: 'flex',
                        justifyContent: 'flex-end',
                        gap: 0.75,
                        px: 2,
                        py: 1.5,
                        borderTop: `1px solid ${COLOR.border.base}`,
                    }}
                >
                    <SspartButton
                        tone='neutral'
                        variant='ghost'
                        onClick={onClose}
                        disabled={updateProject.isPending}>
                        Cancel
                    </SspartButton>
                    <SspartButton onClick={() => void handleSave()} disabled={!canSave}>
                        {updateProject.isPending ? 'Saving…' : 'Save'}
                    </SspartButton>
                </Box>
            </Box>
        </Dialog>
    );
}
