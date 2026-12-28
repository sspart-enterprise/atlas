import { useState, memo } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import AddRounded from '@mui/icons-material/AddRounded';
import TerminalRounded from '@mui/icons-material/TerminalRounded';
import type { IProjectGuardrailScript } from '@atlas/shared';
import {
    useProjectGuardrailScripts,
    useCreateProjectGuardrailScript,
    useUpdateProjectGuardrailScript,
    useDeleteProjectGuardrailScript,
} from '../../hooks/useProjectGuardrails.js';
import { useGuardrailScripts } from '../../hooks/useGuardrails.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';
import { RetryAlert } from '../../components/ApiErrorAlert.js';
import { ScriptModal, type ScriptModalValues } from '../../components/ScriptModal.js';
import { useProjectRole } from '../../hooks/useTeam.js';

// Phase 1.5b — Per-project Scripts tab. Same shape as the Atlas-level
// tab but scoped to a single project. The orchestrator merges
// project-level scripts with org-wide scripts at regen time
// (project entries override atlas entries with the same id).

const ScriptCard = memo(function ScriptCard({
    script,
    onClick,
}: {
    script: IProjectGuardrailScript;
    /** Omit for people who only read (non-admins): the card does not open. */
    onClick?: (() => void) | undefined;
}) {
    return (
        <ButtonBase
            onClick={onClick}
            disabled={!onClick}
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
                <TerminalRounded sx={{ fontSize: 18, color: COLOR.text.secondary }} />
            </Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography sx={{ fontSize: 14, fontWeight: 600, color: COLOR.text.primary }}>
                    {script.name}
                </Typography>
                <Typography
                    sx={{
                        fontSize: 12,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        color: COLOR.text.secondary,
                        mt: 0.125,
                    }}
                >
                    check-{script.id}.sh
                </Typography>
                {script.description ? (
                    <Typography
                        sx={{
                            fontSize: 12.5,
                            color: COLOR.text.secondary,
                            mt: 0.25,
                            lineHeight: 1.5,
                            overflow: 'hidden',
                            display: '-webkit-box',
                            WebkitBoxOrient: 'vertical',
                            WebkitLineClamp: 2,
                        }}
                    >
                        {script.description}
                    </Typography>
                ) : null}
            </Box>
        </ButtonBase>
    );
});

export function ProjectGuardrailScriptsTab({ projectId }: { projectId: string }) {
    const {
        data: scripts = [],
        isLoading,
        isError,
        error,
        refetch,
    } = useProjectGuardrailScripts(projectId);
    const create = useCreateProjectGuardrailScript(projectId);
    const update = useUpdateProjectGuardrailScript(projectId);
    const del = useDeleteProjectGuardrailScript(projectId);
    const toast = useToast();
    // Project scripts are project settings: admins edit, everyone reads.
    const { canAdmin } = useProjectRole(projectId);
    const [modalOpen, setModalOpen] = useState(false);
    const [editing, setEditing] = useState<ScriptModalValues | null>(null);
    const { data: workspaceScripts = [] } = useGuardrailScripts({ enabled: modalOpen && !editing });
    const overridable = workspaceScripts
        .filter((w) => !scripts.some((s) => s.id === w.id))
        .map((w) => ({ id: w.id, name: w.name, body_sh: w.body_sh, body_ps1: w.body_ps1 }));

    function openAdd() {
        setEditing(null);
        setModalOpen(true);
    }
    function openEdit(s: IProjectGuardrailScript) {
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
            toast.show({ message: 'Project script updated' });
        } else {
            await create.mutateAsync(data);
            toast.show({ message: 'Project script added' });
        }
    }
    async function handleDelete(id: string) {
        await del.mutateAsync(id);
        toast.show({ message: 'Project script deleted' });
    }

    return (
        <Box>
            <Stack
                direction={{ xs: 'column', sm: 'row' }}
                sx={{
                    alignItems: { xs: 'stretch', sm: 'center' },
                    justifyContent: 'space-between',
                    gap: { xs: 0.75, sm: 1 },
                    mb: 1.5,
                }}
            >
                <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                    Project-scoped shell scripts. {scripts.length}{' '}
                    {scripts.length === 1 ? 'script' : 'scripts'} configured for this project.
                </Typography>
                {canAdmin && (
                    <Button
                        variant="contained"
                        onClick={openAdd}
                        startIcon={<AddRounded fontSize="small" />}
                        sx={{
                            textTransform: 'none',
                            fontWeight: 600,
                            alignSelf: { xs: 'flex-end', sm: 'auto' },
                            flexShrink: 0,
                        }}
                    >
                        Add script
                    </Button>
                )}
            </Stack>
            {isError ? (
                <RetryAlert
                    error={error}
                    label="Could not load scripts"
                    onRetry={() => void refetch()}
                />
            ) : isLoading ? (
                <Typography variant='caption' sx={{ color: 'text.secondary' }} component='p'>
                    Loading…
                </Typography>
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
                    <Typography variant='h6' sx={{ fontWeight: 600, mb: 0.5 }} component='h6'>
                        No project scripts yet
                    </Typography>
                    <Typography variant='caption' sx={{ mb: 1 }} component='p'>
                        Add a shell script scoped to this project. Org-wide scripts from Atlas
                        Guard-rails apply automatically.
                    </Typography>
                    {canAdmin && (
                        <Button
                            variant="outlined"
                            onClick={openAdd}
                            startIcon={<AddRounded fontSize="small" />}
                        >
                            Add first script
                        </Button>
                    )}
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
                        <ScriptCard
                            key={s.id}
                            script={s}
                            onClick={canAdmin ? () => openEdit(s) : undefined}
                        />
                    ))}
                </Box>
            )}
            <ScriptModal
                open={modalOpen}
                editing={editing}
                onClose={() => setModalOpen(false)}
                onSubmit={handleSubmit}
                onDelete={handleDelete}
                slugSuggestions={overridable}
            />
        </Box>
    );
}
