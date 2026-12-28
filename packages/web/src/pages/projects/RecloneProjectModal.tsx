import { useEffect, useMemo, useRef, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Alert from '@mui/material/Alert';
import CircularProgress from '@mui/material/CircularProgress';
import LinearProgress from '@mui/material/LinearProgress';
import { useNavigate } from 'react-router-dom';
import CloseRounded from '@mui/icons-material/CloseRounded';
import RefreshRounded from '@mui/icons-material/RefreshRounded';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutlined';
import ErrorOutline from '@mui/icons-material/ErrorOutlined';
import RadioButtonUnchecked from '@mui/icons-material/RadioButtonUnchecked';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import WarningAmberRounded from '@mui/icons-material/WarningAmberRounded';
import ArrowForward from '@mui/icons-material/ArrowForward';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { IProject, IProjectRepo } from '@atlas/shared';
import { api } from '../../api/api.js';
import { useRecloneJob } from '../../hooks/useRecloneJob.js';
import { newJobId } from '../../hooks/sse-hub.js';
import { CODE_COLOR } from '../../theme/tokens.js';
import { COLOR } from '../../theme/colors.js';
import { FormHeading } from '../../components/FormHeading.js';

const MONO = '"JetBrains Mono", monospace';

type View = 'confirm' | 'running' | 'success' | 'error';

interface Props {
    open: boolean;
    project: IProject | null;
    /** ADR 0018 — a pull acts on one repo of the project. */
    repo: IProjectRepo | null;
    displayId: string;
    onClose: () => void;
}

interface ChecklistStep {
    key: string;
    label: string;
}

// What reclone-runner.ts does, in order: no clone, no re-index.
const STEPS: ChecklistStep[] = [
    { key: 'stash', label: 'Stash local changes' },
    { key: 'fetch', label: 'Fetch from remote' },
    { key: 'ff', label: 'Fast-forward default branch' },
];

/** Index of the step in progress (STEPS.length once all are done). */
function deriveStepIndex(lines: string[]): number {
    let idx = 0;
    for (const line of lines) {
        if (/Stashing local changes/i.test(line)) idx = Math.max(idx, 1);
        if (/Fetching remote\.\.\. ok/i.test(line)) idx = Math.max(idx, 2);
        if (/Fast-forwarding .*\.\.\. ok/i.test(line)) idx = Math.max(idx, 3);
    }
    return idx;
}

function ProjectChip({
    project,
    repo,
    displayId,
}: {
    project: IProject;
    repo: IProjectRepo;
    displayId: string;
}) {
    return (
        <Box
            sx={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 1.5,
                p: 1.5,
                bgcolor: 'rgba(49,171,70,.06)',
                border: `1px solid rgba(49,171,70,.18)`,
                borderRadius: '10px',
            }}
        >
            <FolderOutlined sx={{ fontSize: 16, color: COLOR.brand.fg, mt: '2px' }} />
            <Box sx={{ flex: 1, minWidth: 0 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <Typography sx={{ fontSize: 13, fontWeight: 600, color: COLOR.text.primary }}>
                        {project.name}
                    </Typography>
                    <Box sx={{ fontFamily: MONO, fontSize: 11, color: COLOR.text.secondary }}>
                        {repo.name}
                    </Box>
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
                        {displayId}
                    </Box>
                </Box>
                <Typography
                    sx={{
                        fontFamily: MONO,
                        fontSize: 11,
                        color: COLOR.text.secondary,
                        mt: 0.25,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                    }}
                >
                    {repo.git_url ? `${repo.git_url} · ${repo.git_path}` : repo.git_path}
                </Typography>
            </Box>
        </Box>
    );
}

const KV_ROW_SX = {
    display: 'grid',
    gridTemplateColumns: '160px 1fr',
    px: 1.5,
    py: 1,
};

export function RecloneProjectModal({ open, project, repo, displayId, onClose }: Props) {
    const qc = useQueryClient();
    const navigate = useNavigate();
    const [view, setView] = useState<View>('confirm');
    const [recloneId, setRecloneId] = useState<string | null>(null);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [startedAt, setStartedAt] = useState<number | null>(null);
    const [elapsedMs, setElapsedMs] = useState<number>(0);
    const terminalRef = useRef<HTMLDivElement | null>(null);

    const job = useRecloneJob(recloneId);

    const statusQuery = useQuery({
        // ADR 0018 — one status per repo, so the repo id is part of the key.
        queryKey: ['project-status', project?.id, repo?.id],
        // `enabled` gates on both ids being present.
        queryFn: () => api.projects.status(project!.id, repo!.id),
        enabled: open && view === 'confirm' && Boolean(project && repo),
        staleTime: 0,
    });

    useEffect(() => {
        if (!open) {
            setView('confirm');
            setRecloneId(null);
            setSubmitError(null);
            setStartedAt(null);
            setElapsedMs(0);
        }
    }, [open]);

    useEffect(() => {
        if (job.status === 'ready') {
            setView('success');
            void qc.invalidateQueries({ queryKey: ['projects'] });
            void qc.invalidateQueries({ queryKey: ['project-status', project?.id, repo?.id] });
        } else if (job.status === 'error') {
            setView('error');
        }
    }, [job.status, qc, project?.id, repo?.id]);

    useEffect(() => {
        if (view !== 'running' || !startedAt) return;
        const id = setInterval(() => setElapsedMs(Date.now() - startedAt), 200);
        return () => clearInterval(id);
    }, [view, startedAt]);

    useEffect(() => {
        if (terminalRef.current) {
            terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
        }
    }, [job.lines.length]);

    const stepIndex = useMemo(() => deriveStepIndex(job.lines), [job.lines]);

    // git's own diffstat on a fast-forward (" 3 files changed, …"); the
    // commit count comes from the runner, which compares HEAD before/after.
    const filesChanged = useMemo(() => {
        let files = 0;
        for (const line of job.lines) {
            const f = line.match(/(\d+)\s+files?\s+changed/i);
            if (f) files = Number(f[1]);
        }
        return files;
    }, [job.lines]);
    const activeStep = STEPS[Math.min(stepIndex, STEPS.length - 1)];

    function handleClose() {
        if (view === 'running') return;
        onClose();
    }

    async function startReclone() {
        if (!project || !repo) return;
        setSubmitError(null);
        // Subscribe (via useRecloneJob) before the POST — see newJobId.
        const id = newJobId();
        setRecloneId(id);
        setStartedAt(Date.now());
        setElapsedMs(0);
        setView('running');
        try {
            await api.projects.reclone(project.id, repo.id, id);
        } catch (e) {
            setRecloneId(null);
            setView('confirm');
            setSubmitError(e instanceof Error ? e.message : 'Could not start the pull');
        }
    }

    function openProject() {
        if (!project) return;
        onClose();
        navigate(`/projects/${project.id}`);
    }

    if (!project || !repo) return null;

    const statusData = statusQuery.data;
    const uncommitted = statusData?.uncommitted ?? 0;

    return (
        <Dialog
            aria-labelledby="reclone-project-title"
            open={open}
            onClose={handleClose}
            maxWidth="md"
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
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, p: 2.5, pb: 0 }}>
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
                                  : COLOR.neutral.bg,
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
                        <RefreshRounded sx={{ color: COLOR.brand.fg, fontSize: 20 }} />
                    )}
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <FormHeading id="reclone-project-title">
                        {view === 'confirm' && 'Pull from remote?'}
                        {view === 'running' && 'Pulling from remote…'}
                        {view === 'success' && 'Pulled from remote'}
                        {view === 'error' && 'Pull failed'}
                    </FormHeading>
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.25 }}>
                        {view === 'confirm' &&
                            'Stash local changes, fetch from remote, and fast-forward.'}
                        {view === 'running' && 'Running git in the background.'}
                        {view === 'success' && 'Workspace is now in sync with the remote.'}
                        {view === 'error' && 'A git command failed.'}
                    </Typography>
                </Box>
                {view !== 'running' && (
                    <IconButton onClick={handleClose} size="small" aria-label="Close">
                        <CloseRounded sx={{ color: COLOR.text.secondary }} />
                    </IconButton>
                )}
            </Box>

            <Box sx={{ p: 2.5, pt: 2 }}>
                <ProjectChip project={project} repo={repo} displayId={displayId} />

                {view === 'confirm' && (
                    <>
                        {statusQuery.isPending ? (
                            <Box
                                sx={{
                                    mt: 2,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    py: 3,
                                }}
                            >
                                <CircularProgress
                                    size={24}
                                    sx={{ color: COLOR.brand.fg }}
                                />
                            </Box>
                        ) : statusQuery.isError ? (
                            <Alert
                                severity="error"
                                sx={{
                                    mt: 2,
                                    fontSize: 12,
                                    '& .MuiAlert-message': { fontSize: 12 },
                                }}
                            >
                                Could not read git status. Is the workspace folder still on disk?
                            </Alert>
                        ) : (
                            <>
                                <Box
                                    sx={{
                                        mt: 2,
                                        border: `1px solid ${COLOR.border.base}`,
                                        borderRadius: '10px',
                                        overflow: 'hidden',
                                    }}
                                >
                                    {[
                                        ['Local HEAD', statusData?.local_head ?? '—', false],
                                        ['Remote HEAD', statusData?.remote_head ?? '—', false],
                                        ['Behind', `${statusData?.behind ?? 0} commits`, false],
                                        [
                                            'Uncommitted',
                                            uncommitted > 0
                                                ? `${uncommitted} modified files`
                                                : 'clean',
                                            uncommitted > 0,
                                        ],
                                    ].map(([k, v, dirty], i) => (
                                        <Box
                                            key={k as string}
                                            sx={{
                                                ...KV_ROW_SX,
                                                borderBottom:
                                                    i < 3
                                                        ? `1px solid ${COLOR.border.base}`
                                                        : 'none',
                                                bgcolor:
                                                    i % 2 === 0
                                                        ? COLOR.bg.elevated
                                                        : COLOR.neutral.bg,
                                            }}
                                        >
                                            <Typography
                                                sx={{ fontSize: 12, color: COLOR.text.secondary }}
                                            >
                                                {k as string}
                                            </Typography>
                                            <Typography
                                                sx={{
                                                    fontFamily: MONO,
                                                    fontSize: 12,
                                                    color: dirty
                                                        ? COLOR.error.fg
                                                        : COLOR.text.primary,
                                                    fontWeight: dirty ? 600 : 400,
                                                }}
                                            >
                                                {v as string}
                                            </Typography>
                                        </Box>
                                    ))}
                                </Box>

                                {uncommitted > 0 && (
                                    <Alert
                                        icon={<WarningAmberRounded sx={{ color: '#C7532F' }} />}
                                        sx={{
                                            mt: 1.5,
                                            bgcolor: 'rgba(199,83,47,.06)',
                                            border: `1px solid rgba(199,83,47,.18)`,
                                            color: COLOR.text.primary,
                                            '& .MuiAlert-message': { fontSize: 12 },
                                        }}
                                    >
                                        <Box component="span" sx={{ fontWeight: 600 }}>
                                            {uncommitted} uncommitted files
                                        </Box>{' '}
                                        will be stashed to{' '}
                                        <Box component="span" sx={{ fontFamily: MONO }}>
                                            .git/atlas-stash/
                                        </Box>{' '}
                                        before pulling. Restore them afterwards with{' '}
                                        <Box component="span" sx={{ fontFamily: MONO }}>
                                            git stash pop
                                        </Box>
                                        .
                                    </Alert>
                                )}
                            </>
                        )}

                        {submitError &&
                        submitError.startsWith('Original credential was deleted') ? (
                            <Alert
                                severity="error"
                                icon={<WarningAmberRounded sx={{ color: COLOR.error.fg }} />}
                                sx={{
                                    mt: 1.5,
                                    bgcolor: 'rgba(220,38,38,.06)',
                                    border: `1px solid rgba(220,38,38,.18)`,
                                    color: COLOR.text.primary,
                                    '& .MuiAlert-message': { fontSize: 13 },
                                }}
                            >
                                <strong>Original credential was deleted</strong>
                                <Box sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.25 }}>
                                    Re-attach a credential in Admin → Service credentials before
                                    pulling.
                                </Box>
                            </Alert>
                        ) : submitError ? (
                            <Alert
                                severity="error"
                                sx={{
                                    mt: 1.5,
                                    fontSize: 12,
                                    '& .MuiAlert-message': { fontSize: 12 },
                                }}
                            >
                                {submitError}
                            </Alert>
                        ) : null}

                        <Box sx={{ mt: 2, display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
                            <Button
                                onClick={handleClose}
                                sx={{ textTransform: 'none', color: COLOR.text.secondary }}
                            >
                                Cancel
                            </Button>
                            {submitError &&
                            submitError.startsWith('Original credential was deleted') ? (
                                <Button
                                    variant="contained"
                                    onClick={() => {
                                        onClose();
                                        navigate('/admin/credentials');
                                    }}
                                    sx={{
                                        textTransform: 'none',
                                        fontWeight: 600,
                                        bgcolor: COLOR.brand.fill,
                                        '&:hover': { bgcolor: COLOR.brand.fill },
                                    }}
                                >
                                    Manage credentials →
                                </Button>
                            ) : (
                                <Button
                                    variant="contained"
                                    color="success"
                                    disabled={statusQuery.isPending || statusQuery.isError}
                                    onClick={() => void startReclone()}
                                    startIcon={<RefreshRounded />}
                                    sx={{ textTransform: 'none', fontWeight: 600 }}
                                >
                                    {uncommitted > 0 ? 'Stash & pull' : 'Pull'}
                                </Button>
                            )}
                        </Box>
                    </>
                )}

                {view === 'running' && (
                    <>
                        <Box sx={{ mt: 2, mb: 2 }}>
                            <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                                <Typography
                                    sx={{
                                        fontSize: 10,
                                        fontWeight: 600,
                                        color: COLOR.text.secondary
                                    }}
                                >
                                    Step {Math.min(stepIndex + 1, STEPS.length)} of {STEPS.length} ·{' '}
                                    {activeStep?.label}
                                </Typography>
                                <Typography
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 11,
                                        color: COLOR.text.secondary,
                                    }}
                                >
                                    {Math.floor(elapsedMs / 1000)}s
                                </Typography>
                            </Box>
                            <LinearProgress
                                variant="determinate"
                                value={(stepIndex / STEPS.length) * 100}
                                sx={{
                                    height: 6,
                                    borderRadius: 3,
                                    bgcolor: COLOR.neutral.bg,
                                    '& .MuiLinearProgress-bar': {
                                        bgcolor: COLOR.brand.fill,
                                    },
                                }}
                            />
                        </Box>

                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mb: 2 }}>
                            {STEPS.map((s, i) => {
                                const done = i < stepIndex;
                                const active = i === stepIndex;
                                return (
                                    <Box
                                        key={s.key}
                                        sx={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 1,
                                            p: 1,
                                            border: `1px solid ${active ? COLOR.brand.mark : COLOR.border.base}`,
                                            bgcolor: active ? 'rgba(0,122,201,.04)' : 'transparent',
                                            borderRadius: '8px',
                                        }}
                                    >
                                        {done ? (
                                            <CheckCircleOutline
                                                sx={{ color: COLOR.brand.fg, fontSize: 18 }}
                                            />
                                        ) : active ? (
                                            <CircularProgress
                                                size={16}
                                                sx={{ color: COLOR.brand.fg }}
                                            />
                                        ) : (
                                            <RadioButtonUnchecked
                                                sx={{ color: COLOR.text.tertiary, fontSize: 18 }}
                                            />
                                        )}
                                        <Typography
                                            sx={{
                                                fontSize: 13,
                                                color:
                                                    done || active
                                                        ? COLOR.text.primary
                                                        : COLOR.text.secondary,
                                                fontWeight: active ? 600 : 400,
                                            }}
                                        >
                                            {s.label}
                                        </Typography>
                                    </Box>
                                );
                            })}
                        </Box>

                        <Typography
                            sx={{
                                fontSize: 10,
                                fontWeight: 600,
                                color: COLOR.text.secondary,
                                mb: 0.5
                            }}
                        >
                            git · live output
                        </Typography>
                        <Box
                            ref={terminalRef}
                            sx={{
                                bgcolor: CODE_COLOR.terminalBg,
                                color: CODE_COLOR.terminalFgOk,
                                fontFamily: MONO,
                                fontSize: 11,
                                lineHeight: 1.6,
                                borderRadius: '8px',
                                p: 1.5,
                                height: 160,
                                overflowY: 'auto',
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                            }}
                        >
                            {job.lines.slice(-200).join('\n') || 'Waiting for output…'}
                        </Box>

                        <Box
                            sx={{
                                mt: 2,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                            }}
                        >
                            <Typography sx={{ fontSize: 11, color: COLOR.text.secondary }}>
                                Closing disabled — pull in progress
                            </Typography>
                            <Button
                                variant="contained"
                                disabled
                                startIcon={<CircularProgress size={14} color="inherit" />}
                                sx={{ textTransform: 'none', fontWeight: 600 }}
                            >
                                Pulling…
                            </Button>
                        </Box>
                    </>
                )}

                {view === 'success' && (
                    <>
                        <Alert
                            icon={<CheckCircleOutline sx={{ color: COLOR.brand.fg }} />}
                            sx={{
                                mt: 2,
                                bgcolor: 'rgba(49,171,70,.08)',
                                color: COLOR.text.primary,
                                '& .MuiAlert-message': { fontSize: 13 },
                            }}
                        >
                            <strong>
                                {job.commitsPulled === null
                                    ? 'Pull complete'
                                    : job.commitsPulled > 0
                                      ? `Fast-forwarded ${job.commitsPulled} commit${job.commitsPulled === 1 ? '' : 's'}`
                                      : 'Already up to date'}
                                {filesChanged > 0 &&
                                    ` · ${filesChanged} file${filesChanged === 1 ? '' : 's'} changed`}
                                {` · ${Math.max(1, Math.round(elapsedMs / 1000))}s`}
                            </strong>
                            {job.stashPath && (
                                <Box
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 12,
                                        color: COLOR.text.secondary,
                                        mt: 0.25,
                                    }}
                                >
                                    Your stashed files are kept in {job.stashPath}
                                </Box>
                            )}
                        </Alert>

                        <Typography
                            sx={{
                                mt: 2,
                                fontSize: 10,
                                fontWeight: 600,
                                color: COLOR.text.secondary,
                                mb: 0.5
                            }}
                        >
                            git · transcript
                        </Typography>
                        <Box
                            sx={{
                                bgcolor: CODE_COLOR.terminalBg,
                                color: CODE_COLOR.terminalFgOk,
                                fontFamily: MONO,
                                fontSize: 11,
                                lineHeight: 1.6,
                                borderRadius: '8px',
                                p: 1.5,
                                maxHeight: 160,
                                overflowY: 'auto',
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                            }}
                        >
                            {job.lines.slice(-30).join('\n')}
                            {`\n\nCompleted in ${Math.max(1, Math.round(elapsedMs / 1000))}s`}
                        </Box>

                        <Box sx={{ mt: 2, display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
                            <Button
                                variant="contained"
                                color="success"
                                endIcon={<ArrowForward />}
                                onClick={() => void openProject()}
                                sx={{ textTransform: 'none', fontWeight: 600 }}
                            >
                                Open project
                            </Button>
                        </Box>
                    </>
                )}

                {view === 'error' && (
                    <>
                        <Alert
                            severity="error"
                            icon={<ErrorOutline sx={{ color: COLOR.error.fg }} />}
                            sx={{
                                mt: 2,
                                bgcolor: 'rgba(220,38,38,.06)',
                                color: COLOR.text.primary,
                                '& .MuiAlert-message': { fontSize: 13 },
                            }}
                        >
                            <strong>{activeStep?.label} failed</strong>
                            <Box sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.25 }}>
                                Possible cause: diverged history, missing branch, or auth failure.
                                See stderr below.
                            </Box>
                        </Alert>

                        <Typography
                            sx={{
                                mt: 2,
                                fontSize: 10,
                                fontWeight: 600,
                                color: COLOR.text.secondary,
                                mb: 0.5
                            }}
                        >
                            git · stderr
                        </Typography>
                        <Box
                            sx={{
                                bgcolor: CODE_COLOR.terminalBg,
                                color: CODE_COLOR.terminalFgErr,
                                fontFamily: MONO,
                                fontSize: 11,
                                lineHeight: 1.6,
                                borderRadius: '8px',
                                p: 1.5,
                                maxHeight: 200,
                                overflowY: 'auto',
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                            }}
                        >
                            {job.errorDetail ||
                                job.lines.slice(-30).join('\n') ||
                                'No stderr captured.'}
                        </Box>

                        <Box sx={{ mt: 2, display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
                            <Button
                                onClick={onClose}
                                sx={{ textTransform: 'none', color: COLOR.text.secondary }}
                            >
                                Close
                            </Button>
                            <Button
                                variant="contained"
                                onClick={() => {
                                    setRecloneId(null);
                                    setView('confirm');
                                }}
                                sx={{ textTransform: 'none', fontWeight: 600 }}
                            >
                                Try again
                            </Button>
                        </Box>
                    </>
                )}
            </Box>
        </Dialog>
    );
}
