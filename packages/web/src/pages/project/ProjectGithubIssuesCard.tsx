import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import MenuItem from '@mui/material/MenuItem';
import Skeleton from '@mui/material/Skeleton';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import AddRounded from '@mui/icons-material/AddRounded';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import EditRounded from '@mui/icons-material/EditRounded';
import SyncRounded from '@mui/icons-material/SyncRounded';
import type { IGithubIssueSource, IProject } from '@atlas/shared';
import { githubIssueHooks } from '../../hooks/useGithubIssues.js';
import { gitlabIssueHooks } from '../../hooks/useGitlabIssues.js';
import { useProjectRepos } from '../../hooks/useProjectRepos.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { useWorkflows } from '../../hooks/useWorkflows.js';
import { useToast } from '../../hooks/useToast.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { ConfirmActionModal } from '../../components/ConfirmActionModal.js';
import { RowActionMenu } from '../../components/RowActionMenu.js';

const MONO = '"JetBrains Mono", monospace';
const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

type Tracker = 'github' | 'gitlab';

const TRACKERS = {
    github: {
        hooks: githubIssueHooks,
        host: 'GitHub',
        title: 'GitHub Issues',
        labelHelp: 'An issue must carry all of these. Only people who can label issues can send work to Atlas.',
    },
    gitlab: {
        hooks: gitlabIssueHooks,
        host: 'GitLab',
        title: 'GitLab Issues',
        labelHelp:
            'An issue must carry all of these. Only Reporters and above can label issues, so the label is the approval.',
    },
} as const;

/** A project's GitHub (or GitLab) Issues sources: one repo + labels + optional workflow per row. */
export function ProjectGithubIssuesCard({ project, tracker = 'github' }: { project: IProject; tracker?: Tracker }) {
    const projectId = project.id;
    const { hooks, title } = TRACKERS[tracker];
    const { canAdmin } = useProjectRole(projectId);
    const { data: sources, isLoading, error } = hooks.useSources(projectId);
    const { data: repos = [] } = useProjectRepos(projectId);
    const { data: workflows = [] } = useWorkflows();
    const remove = hooks.useDelete(projectId);
    const sync = hooks.useSync(projectId);
    const toast = useToast();
    const [adding, setAdding] = useState(false);
    const [editing, setEditing] = useState<IGithubIssueSource | null>(null);
    const [removing, setRemoving] = useState<IGithubIssueSource | null>(null);

    const repoName = (id: string) => repos.find((r) => r.id === id)?.name ?? id;
    const workflowName = (id: string | null) =>
        id ? (workflows.find((w) => w.id === id)?.name ?? id) : null;

    async function confirmRemove() {
        if (!removing) return;
        try {
            await remove.mutateAsync(removing.id);
            toast.show({ message: 'Source deleted' });
        } catch (e) {
            toast.show({ message: errText(e, 'Could not delete the source') });
        }
        setRemoving(null);
    }

    async function runSync() {
        try {
            const r = await sync.mutateAsync();
            toast.show({
                message: `Imported ${r.imported} (${r.queued} queued, ${r.needs_workflow} need a workflow), refreshed ${r.updated}, ${r.comments_posted} comment(s) out.`,
            });
        } catch (e) {
            toast.show({ message: errText(e, 'Sync failed') });
        }
    }

    return (
        <Box
            sx={{
                background: ATLAS_PALETTE.white,
                border: `1px solid ${ATLAS_PALETTE.slate10}`,
                borderRadius: '12px',
                p: 4,
                mb: 3,
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, mb: 3, flexWrap: 'wrap' }}>
                <Box sx={{ flex: '1 1 240px', minWidth: 0 }}>
                    <Typography sx={{ fontSize: 16, fontWeight: 600, color: ATLAS_PALETTE.slate }}>
                        {title}
                    </Typography>
                    <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mt: 0.5 }}>
                        Open issues that carry every label of a source become Tasks. Atlas comments
                        on the issue as the Task moves and closes it when the Task is done.
                    </Typography>
                </Box>
                {canAdmin && (
                    <Box sx={{ display: 'flex', gap: 1.5, flexShrink: 0 }}>
                        <Button
                            variant="outlined"
                            size="small"
                            startIcon={<SyncRounded />}
                            onClick={() => void runSync()}
                            disabled={sync.isPending || !sources?.length}
                            sx={{ textTransform: 'none' }}
                        >
                            {sync.isPending ? 'Syncing…' : 'Sync now'}
                        </Button>
                        <Button
                            variant="outlined"
                            size="small"
                            startIcon={<AddRounded />}
                            onClick={() => setAdding(true)}
                            sx={{ textTransform: 'none' }}
                        >
                            Add source
                        </Button>
                    </Box>
                )}
            </Box>

            {isLoading && <Skeleton variant="rectangular" height={64} sx={{ borderRadius: '8px' }} />}
            {error && <Alert severity="error">{errText(error, 'Could not load the sources')}</Alert>}
            {sources?.length === 0 && (
                <Typography sx={{ py: 4, textAlign: 'center', fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                    No {title} sources yet.
                </Typography>
            )}

            {sources?.map((s) => (
                <Box
                    key={s.id}
                    data-testid={`${tracker}-issue-source-${s.id}`}
                    sx={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 2,
                        py: 2,
                        borderTop: `1px solid ${ATLAS_PALETTE.slate06}`,
                        '&:first-of-type': { borderTop: 0 },
                    }}
                >
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                            <Chip label={repoName(s.repo_id)} size="small" sx={{ fontFamily: MONO, fontSize: 11 }} />
                            {s.labels.map((l) => (
                                <Chip key={l} label={l} size="small" variant="outlined" sx={{ fontSize: 11 }} />
                            ))}
                        </Box>
                        <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60, mt: 1 }}>
                            {workflowName(s.workflow_id) ?? 'No workflow: Tasks stay Draft'} · Syncs as{' '}
                            {s.owner_name ?? 'nobody'}
                        </Typography>
                        {s.last_sync_ok === false && s.last_sync_message && (
                            <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.error, mt: 0.5 }}>
                                {s.last_sync_message}
                            </Typography>
                        )}
                    </Box>
                    {canAdmin && (
                        <RowActionMenu
                            ariaLabel={`Actions for source ${s.id}`}
                            items={[
                                { label: 'Edit', icon: <EditRounded fontSize="small" />, onClick: () => setEditing(s) },
                                {
                                    label: 'Delete',
                                    icon: <DeleteOutlineRounded fontSize="small" />,
                                    onClick: () => setRemoving(s),
                                    danger: true,
                                    dividerAbove: true,
                                },
                            ]}
                        />
                    )}
                </Box>
            ))}

            {(adding || editing) && (
                <SourceDialog
                    tracker={tracker}
                    projectId={projectId}
                    source={editing}
                    onClose={() => {
                        setAdding(false);
                        setEditing(null);
                    }}
                />
            )}
            <ConfirmActionModal
                open={removing !== null}
                title="Delete this source?"
                body="Atlas stops importing issues that match it. Tasks it already created stay."
                confirmLabel="Delete"
                tone="destructive"
                busy={remove.isPending}
                onCancel={() => setRemoving(null)}
                onConfirm={() => void confirmRemove()}
            />
        </Box>
    );
}

function SourceDialog({
    tracker,
    projectId,
    source,
    onClose,
}: {
    tracker: Tracker;
    projectId: string;
    source: IGithubIssueSource | null;
    onClose: () => void;
}) {
    const { data: allRepos = [] } = useProjectRepos(projectId);
    const { data: workflows = [] } = useWorkflows();
    const { hooks, host, title, labelHelp } = TRACKERS[tracker];
    const create = hooks.useCreate(projectId);
    const update = hooks.useUpdate(projectId);
    const toast = useToast();
    // Only a repo on this host with a server credential can be polled.
    const repos = allRepos.filter((r) => r.credential_id && r.provider === tracker);
    const [repoId, setRepoId] = useState(source?.repo_id ?? '');
    const [labels, setLabels] = useState<string[]>(source?.labels ?? []);
    const [workflowId, setWorkflowId] = useState(source?.workflow_id ?? '');
    const [error, setError] = useState<string | null>(null);

    const options = workflows.filter(
        (w) => w.input_kind === 'item' && (!w.project_id || w.project_id === projectId)
    );
    const busy = create.isPending || update.isPending;
    const effectiveRepo = repoId || repos[0]?.id || '';
    const tooLong = labels.filter((l) => l.length > 50);
    const canSave = labels.length > 0 && labels.length <= 10 && tooLong.length === 0 && Boolean(effectiveRepo) && !busy;
    const noRepo = !source && allRepos.length > 0 && repos.length === 0;

    async function save() {
        setError(null);
        const wf = workflowId || null;
        try {
            if (source) await update.mutateAsync({ id: source.id, data: { labels, workflow_id: wf } });
            else await create.mutateAsync({ repo_id: effectiveRepo, labels, workflow_id: wf });
            toast.show({ message: source ? 'Source saved' : 'Source added' });
            onClose();
        } catch (e) {
            setError(errText(e, 'Could not save the source'));
        }
    }

    return (
        <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontSize: 18, fontWeight: 600 }}>
                {source ? `Edit ${title} source` : `Add ${title} source`}
            </DialogTitle>
            <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 4, pt: '8px !important' }}>
                {noRepo ? (
                    <Typography sx={{ fontSize: 14 }}>
                        Attach a {host} credential to a repo on the Repos tab first.
                    </Typography>
                ) : (
                    <>
                        {!source && (
                            <TextField
                                select
                                label="Repo"
                                value={effectiveRepo}
                                onChange={(e) => setRepoId(e.target.value)}
                                fullWidth
                            >
                                {repos.map((r) => (
                                    <MenuItem key={r.id} value={r.id}>
                                        {r.name}
                                    </MenuItem>
                                ))}
                            </TextField>
                        )}
                        <Autocomplete
                            multiple
                            freeSolo
                            options={[] as string[]}
                            value={labels}
                            onChange={(_, v) => setLabels(v.map((x) => x.trim()).filter(Boolean))}
                            renderValue={(v, getProps) =>
                                v.map((l, i) => {
                                    const { key, ...p } = getProps({ index: i });
                                    return <Chip key={key} label={l} size="small" {...p} />;
                                })
                            }
                            renderInput={(params) => (
                                <TextField
                                    {...params}
                                    label="Labels"
                                    error={tooLong.length > 0}
                                    helperText={
                                        tooLong.length > 0
                                            ? `A label can be at most 50 characters: ${tooLong.join(', ')}`
                                            : labelHelp
                                    }
                                />
                            )}
                        />
                        <TextField
                            select
                            label="Workflow"
                            value={workflowId}
                            onChange={(e) => setWorkflowId(e.target.value)}
                            fullWidth
                        >
                            <MenuItem value="">No workflow (leave Tasks as Draft)</MenuItem>
                            {options.map((w) => (
                                <MenuItem key={w.id} value={w.id}>
                                    {w.name}
                                </MenuItem>
                            ))}
                        </TextField>
                    </>
                )}
                {error && <Alert severity="error">{error}</Alert>}
            </DialogContent>
            <DialogActions sx={{ px: 6, pb: 4, gap: 2 }}>
                <Button variant="outlined" onClick={onClose} disabled={busy}>
                    Cancel
                </Button>
                {!noRepo && (
                    <Button variant="contained" onClick={() => void save()} disabled={!canSave}>
                        {busy ? 'Saving…' : source ? 'Save' : 'Add source'}
                    </Button>
                )}
            </DialogActions>
        </Dialog>
    );
}
