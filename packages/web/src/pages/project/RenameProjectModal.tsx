import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import TextField from '@mui/material/TextField';
import type { IProject } from '@atlas/shared';
import { useUpdateProject } from '../../hooks/useProjects.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';
import { SspartButton } from '@sspart/ui/button';

import { SspartAlert } from '@sspart/ui/feedback';

import { SspartDialog } from '@sspart/ui/overlays';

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
        <SspartDialog
            open={open}
            onClose={onClose}
            persistent={updateProject.isPending}
            title={<>Rename project{' '}<Box
                    component="span"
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
                </Box></>}
            icon='edit'
            description='Display label only. The workspace folder on disk and all git operations are unaffected.'
            actions={<>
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
            </>}>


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
                <Box
                    sx={{
                        mt: 1
                    }}>
                    <SspartAlert tone="error">
                        {error}
                    </SspartAlert>
                </Box>
            )}


        </SspartDialog>
    );
}
