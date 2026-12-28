import { useEffect, useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import CircularProgress from '@mui/material/CircularProgress';
import Autocomplete from '@mui/material/Autocomplete';
import AddRounded from '@mui/icons-material/AddRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import TerminalRounded from '@mui/icons-material/TerminalRounded';
import type { AgentCli, ICliSession, IIssueTreeResponse } from '@atlas/shared';
import { DEFAULT_MODEL_BY_CLI } from '@atlas/shared';
import { CLI_OPTIONS } from '../utils/cliPresentation.js';
import { useCreateCliSession } from '../hooks/useCliSessions.js';
import { useProjects } from '../hooks/useProjects.js';
import { useProjectRoles } from '../hooks/useTeam.js';
import { useProjectRepos } from '../hooks/useProjectRepos.js';
import { useCliModels } from '../hooks/useCliModels.js';
import { flattenIssueTree, useIssues } from '../hooks/useIssues.js';
import { useNavigate } from 'react-router-dom';
import { useToast } from '../hooks/useToast.js';
import { toastFromError } from '../utils/apiErrorToast.js';
import { useRunnerMode } from '../hooks/useRunners.js';
import { RunnerPicker } from './RunnerPicker.js';
import { COLOR } from '../theme/colors.js';

interface ItemPickerOption {
    id: string;
    title: string;
    groupLabel: string;
}

function buildItemOptions(tree: IIssueTreeResponse): ItemPickerOption[] {
    return [
        ...tree.tasks.map((t) => ({ id: t.id, title: t.title, groupLabel: 'Tasks' })),
        ...flattenIssueTree(tree.tree)
            .filter((n) => n.kind === 'sub_task')
            .map((n) => ({ id: n.id, title: n.title, groupLabel: 'Sub-tasks' })),
    ];
}

interface StartSessionDialogProps {
    open: boolean;
    onClose: () => void;
    onCreated: (s: ICliSession) => void;
    /** Pre-select a project; the user can still change it. */
    defaultProjectId?: string | undefined;
}

export function StartSessionDialog({
    open,
    onClose,
    onCreated,
    defaultProjectId,
}: StartSessionDialogProps) {
    const { data: allProjects = [] } = useProjects();
    // Terminal sessions on a project need a member; viewers can't start one.
    const roleOf = useProjectRoles(allProjects.map((p) => p.id));
    const projects = allProjects.filter((p) => roleOf(p.id).canWrite);
    const { data: cliModels = [] } = useCliModels();
    const createMutation = useCreateCliSession();
    const toast = useToast();
    const navigate = useNavigate();
    const runnerMode = useRunnerMode();
    const [runnerId, setRunnerId] = useState('');

    const [projectId, setProjectId] = useState(defaultProjectId ?? '');
    // ADR 0018 — a session opens on one repo of the project. Empty = the first
    // one, which is also the only choice for a single-repo project.
    const [repoId, setRepoId] = useState('');
    const [itemId, setItemId] = useState('');
    const [title, setTitle] = useState('');
    const [branchName, setBranchName] = useState('');
    const [initialPrompt, setInitialPrompt] = useState('');
    const [cli, setCli] = useState<AgentCli>('claude');
    const [model, setModel] = useState(DEFAULT_MODEL_BY_CLI.claude);

    // useState only consults its initializer on first mount, so a caller that
    // mounts this dialog before `defaultProjectId` is known (data still
    // loading) and then updates the prop would never see it propagate. Sync
    // the projectId field whenever the prop changes WHILE the dialog is
    // closed — avoids stomping a partially-filled-in form mid-edit.
    useEffect(() => {
        if (!open && defaultProjectId !== undefined) {
            setProjectId(defaultProjectId);
        }
    }, [open, defaultProjectId]);

    const { data: repos = [] } = useProjectRepos(projectId);
    const effectiveRepoId = repoId || repos[0]?.id || '';
    // Only while open and scoped to a project: the dialog is always mounted,
    // and with no project this fetched every project's tree (3.4 MB on a
    // 2,100-task workspace) on every Terminal visit, then discarded it.
    const { data: issuesData } = useIssues({ projectId, enabled: open && Boolean(projectId) });
    const itemOptions = useMemo<ItemPickerOption[]>(() => {
        if (!projectId || !issuesData) return [];
        return buildItemOptions(issuesData);
    }, [projectId, issuesData]);

    const modelsForCli = useMemo(() => cliModels.filter((m) => m.cli === cli), [cliModels, cli]);
    const defaultModelForCli = DEFAULT_MODEL_BY_CLI[cli];

    function handleCliChange(_: unknown, next: AgentCli | null) {
        if (!next || next === cli) return;
        setCli(next);
        // The previously selected model is almost certainly from another CLI's
        // registry, so reset to that CLI's default. The model select renders
        // out of `modelsForCli` anyway, so a stale value would just blank out.
        setModel(DEFAULT_MODEL_BY_CLI[next]);
    }

    function reset() {
        setProjectId(defaultProjectId ?? '');
        setRepoId('');
        setItemId('');
        setTitle('');
        setBranchName('');
        setInitialPrompt('');
        setCli('claude');
        setModel(DEFAULT_MODEL_BY_CLI.claude);
    }

    function handleClose() {
        // The Cancel/close-icon buttons that call handleClose are both
        // `disabled={isPending}`, and browsers/jsdom block click events on
        // natively-disabled buttons — so this guard can't be reached by
        // clicking through the UI. Kept as defense against a non-UI caller.
        /* v8 ignore next */
        if (createMutation.isPending) return;
        reset();
        onClose();
    }

    function handleStart() {
        // The "Start session" button is `disabled={!projectId || isPending}`,
        // so a real/jsdom click can never reach handleStart with an empty
        // projectId — the disabled attribute blocks the click entirely.
        /* v8 ignore next */
        if (!projectId || (runnerMode && !runnerId)) return;
        const trimmedTitle = title.trim();
        const trimmedBranch = branchName.trim();
        const trimmedPrompt = initialPrompt.trim();
        const input: Parameters<typeof createMutation.mutate>[0] = {
            project_id: projectId,
            cli,
            model: model || defaultModelForCli,
        };
        if (effectiveRepoId) input.repo_id = effectiveRepoId;
        if (trimmedTitle) input.title = trimmedTitle;
        if (trimmedBranch) input.branch_name = trimmedBranch;
        if (trimmedPrompt) input.initial_prompt = trimmedPrompt;
        if (itemId) input.item_id = itemId;
        if (runnerMode) input.runner_id = runnerId;
        createMutation.mutate(input, {
            onSuccess: (created) => {
                reset();
                onCreated(created);
            },
            onError: (err: Error) => {
                toast.show(toastFromError(err, navigate, 'Could not start session'));
            },
        });
    }

    const accent = COLOR.brand.fg;
    const isPending = createMutation.isPending;

    return (
        <Dialog
            aria-labelledby="start-session-title"
            open={open}
            onClose={handleClose}
            fullWidth
            slotProps={{
                paper: {
                    sx: {
                        width: 720,
                        maxWidth: '92vw',
                        borderRadius: '14px',
                        overflow: 'hidden',
                        m: 1,
                    },
                },
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5, p: 2, pb: 1.5 }}>
                <Box
                    sx={{
                        width: 34,
                        height: 34,
                        borderRadius: '8px',
                        background: `${accent}1A`,
                        color: accent,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                    }}
                >
                    <TerminalRounded sx={{ fontSize: 20 }} />
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography
                        id="start-session-title"
                        sx={{
                            fontSize: 18,
                            fontWeight: 700,
                            color: COLOR.text.primary,
                            lineHeight: 1.2,
                        }}
                    >
                        Start a Terminal session
                    </Typography>
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.25 }}>
                        Spawns Claude Code, GitHub Copilot, Codex, Gemini or OpenCode in a fresh
                        worktree for the chosen project.
                    </Typography>
                </Box>
                <IconButton
                    aria-label="Close"
                    onClick={handleClose}
                    size="small"
                    disabled={isPending}
                    sx={{ color: COLOR.text.secondary, flexShrink: 0 }}
                >
                    <CloseRounded fontSize="small" />
                </IconButton>
            </Box>

            <Box sx={{ px: 2, pt: 1.5, pb: 1.5, maxHeight: '62vh', overflow: 'auto' }}>
                {runnerMode && (
                    <RunnerPicker value={runnerId} onChange={setRunnerId} disabled={isPending} />
                )}

                <Box sx={{ mb: 1.5 }}>
                    <Typography
                        variant='caption2'
                        sx={{ display: 'block', color: COLOR.text.secondary, mb: 0.5 }}
                    >
                        CLI
                    </Typography>
                    <ToggleButtonGroup
                        value={cli}
                        exclusive
                        onChange={handleCliChange}
                        disabled={isPending}
                        size="small"
                        fullWidth
                    >
                        {CLI_OPTIONS.map((opt) => (
                            <ToggleButton
                                key={opt.value}
                                value={opt.value}
                                sx={{ textTransform: 'none' }}
                            >
                                {opt.label}
                            </ToggleButton>
                        ))}
                    </ToggleButtonGroup>
                </Box>

                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
                        columnGap: 2,
                        rowGap: 1.5,
                        mb: 1.5,
                    }}
                >
                    <TextField
                        select
                        size="small"
                        label="Project"
                        value={projectId}
                        onChange={(e) => {
                            setProjectId(e.target.value);
                            setRepoId('');
                            setItemId('');
                        }}
                        required
                        fullWidth
                        autoFocus
                        disabled={isPending}
                    >
                        {projects.map((p) => (
                            <MenuItem key={p.id} value={p.id}>
                                {p.name}
                            </MenuItem>
                        ))}
                    </TextField>
                    {repos.length > 1 && (
                        <TextField
                            select
                            size="small"
                            label="Repo"
                            value={effectiveRepoId}
                            onChange={(e) => setRepoId(e.target.value)}
                            required
                            fullWidth
                            disabled={isPending}
                            helperText="Which repo this terminal opens on"
                        >
                            {repos.map((r) => (
                                <MenuItem key={r.id} value={r.id}>
                                    {r.name}
                                </MenuItem>
                            ))}
                        </TextField>
                    )}
                    <TextField
                        select
                        size="small"
                        label="Model"
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        fullWidth
                        disabled={isPending}
                    >
                        {modelsForCli.length === 0 ? (
                            <MenuItem value={defaultModelForCli}>{defaultModelForCli}</MenuItem>
                        ) : (
                            modelsForCli.map((m) => (
                                <MenuItem key={m.id} value={m.model_name}>
                                    {m.model_name}
                                    {m.note ? ` — ${m.note}` : ''}
                                </MenuItem>
                            ))
                        )}
                    </TextField>
                </Box>

                <Box sx={{ mb: 1.5 }}>
                    <Autocomplete<ItemPickerOption>
                        options={itemOptions}
                        value={itemOptions.find((o) => o.id === itemId) ?? null}
                        onChange={(_, next) => setItemId(next?.id ?? '')}
                        groupBy={(o) => o.groupLabel}
                        getOptionLabel={(o) => `${o.id} — ${o.title}`}
                        isOptionEqualToValue={(a, b) => a.id === b.id}
                        disabled={!projectId || isPending}
                        fullWidth
                        renderInput={(params) => (
                            <TextField
                                {...params}
                                size="small"
                                label="Item (optional)"
                                placeholder={
                                    projectId ? 'Search by id or title…' : 'Pick a project first'
                                }
                                helperText="Anchors the session to an Atlas item — Atlas writes the item context into `.atlas/current-task.md` (with your initial prompt appended). Sub-tasks created from the CLI nest under this item."
                            />
                        )}
                    />
                </Box>

                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
                        columnGap: 2,
                        rowGap: 1.5,
                        mb: 1.5,
                    }}
                >
                    <TextField
                        size="small"
                        label="Title (optional)"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="Defaults to Session <short-id>"
                        fullWidth
                        disabled={isPending}
                    />
                    <TextField
                        size="small"
                        label="Branch name (optional)"
                        value={branchName}
                        onChange={(e) => setBranchName(e.target.value)}
                        placeholder="<prefix>/terminal/<short-id>"
                        helperText="Leave empty to auto-generate with the project's branch prefix."
                        fullWidth
                        disabled={isPending}
                    />
                </Box>

                <TextField
                    size="small"
                    label="Initial prompt (optional)"
                    value={initialPrompt}
                    onChange={(e) => setInitialPrompt(e.target.value)}
                    placeholder="e.g. What files are in this repo?"
                    helperText="Typed into the PTY after the welcome screen renders."
                    multiline
                    minRows={2}
                    maxRows={6}
                    fullWidth
                    disabled={isPending}
                />
            </Box>

            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    gap: 1,
                    px: 2,
                    py: 1.5,
                    borderTop: `1px solid ${COLOR.border.base}`,
                }}
            >
                <Button
                    onClick={handleClose}
                    disabled={isPending}
                    sx={{ color: COLOR.text.secondary, textTransform: 'none' }}
                >
                    Cancel
                </Button>
                <Button
                    variant="contained"
                    onClick={handleStart}
                    disabled={!projectId || (runnerMode && !runnerId) || isPending}
                    startIcon={
                        isPending ? <CircularProgress size={16} color="inherit" /> : <AddRounded />
                    }
                    sx={{
                        textTransform: 'none',
                        background: COLOR.brand.fill,
                        '&:hover': { background: COLOR.brand.fillHover },
                    }}
                >
                    {isPending ? 'Starting…' : 'Start session'}
                </Button>
            </Box>
        </Dialog>
    );
}
