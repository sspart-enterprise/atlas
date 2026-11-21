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
import type { IAzdoSource, IProject } from '@atlas/shared';
import {
    useAzdoAreas,
    useAzdoConnection,
    useAzdoProjects,
    useAzdoSources,
    useAzdoStates,
    useClearAzdoKey,
    useCreateAzdoSource,
    useDeleteAzdoSource,
    useSetAzdoKey,
    useSyncAzdo,
    useUpdateAzdoSource,
} from '../../hooks/useAzdo.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useProjectRepos } from '../../hooks/useProjectRepos.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { useWorkflows } from '../../hooks/useWorkflows.js';
import { useToast } from '../../hooks/useToast.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { ConfirmActionModal } from '../../components/ConfirmActionModal.js';
import { RowActionMenu } from '../../components/RowActionMenu.js';

const MONO = '"JetBrains Mono", monospace';
const DEFAULT_TYPES = ['Task', 'Bug', 'User Story'];
const DEFAULT_DONE = 'Closed';
const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** A project's Azure DevOps Boards sources (ADR 0054): one Azure project + area path + types + repos per row, on the org's one token. */
export function ProjectAzdoCard({ project }: { project: IProject }) {
    const projectId = project.id;
    const { canAdmin } = useProjectRole(projectId);
    const orgAdmin = useCurrentUser()?.org_role === 'admin';
    const { data: conn } = useAzdoConnection();
    const { data: sources, isLoading, error } = useAzdoSources(projectId);
    const { data: repos = [] } = useProjectRepos(projectId);
    const { data: workflows = [] } = useWorkflows();
    const remove = useDeleteAzdoSource(projectId);
    const clearKey = useClearAzdoKey();
    const sync = useSyncAzdo(projectId);
    const toast = useToast();
    const [connecting, setConnecting] = useState(false);
    const [disconnecting, setDisconnecting] = useState(false);
    const [adding, setAdding] = useState(false);
    const [editing, setEditing] = useState<IAzdoSource | null>(null);
    const [removing, setRemoving] = useState<IAzdoSource | null>(null);

    const configured = conn?.configured === true;
    const repoName = (id: string) => repos.find((r) => r.id === id)?.name ?? id;
    const workflowName = (id: string | null) => (id ? (workflows.find((w) => w.id === id)?.name ?? id) : null);
    const connectedLine = `Connected${conn?.org_url ? ` to ${conn.org_url}` : ''}${conn?.key_owner_name ? ` as ${conn.key_owner_name}` : ''}`;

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

    async function confirmDisconnect() {
        try {
            await clearKey.mutateAsync();
        } catch (e) {
            toast.show({ message: errText(e, 'Could not disconnect Azure DevOps') });
        }
        setDisconnecting(false);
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
            data-testid="project-azdo-card"
            sx={{
                background: ATLAS_PALETTE.white,
                border: `1px solid ${ATLAS_PALETTE.slate10}`,
                borderRadius: '12px',
                p: 4,
                mb: 3,
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, mb: 2, flexWrap: 'wrap' }}>
                <Box sx={{ flex: '1 1 240px', minWidth: 0 }}>
                    <Typography sx={{ fontSize: 16, fontWeight: 600, color: ATLAS_PALETTE.slate }}>Azure DevOps</Typography>
                    <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mt: 0.5 }}>
                        Open work items of a source&apos;s types under its area path become Tasks. Atlas comments as the
                        Task moves and sets the work item&apos;s done state.
                    </Typography>
                </Box>
                {canAdmin && configured && (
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
                            Add Azure DevOps source
                        </Button>
                    </Box>
                )}
            </Box>

            {conn && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 3, flexWrap: 'wrap' }}>
                    <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate, overflowWrap: 'anywhere' }}>
                        {configured ? connectedLine : 'Not connected'}
                    </Typography>
                    {orgAdmin && (
                        <>
                            <Button size="small" onClick={() => setConnecting(true)} sx={{ textTransform: 'none' }}>
                                {configured ? 'Replace token' : 'Connect'}
                            </Button>
                            {configured && (
                                <Button
                                    size="small"
                                    color="error"
                                    onClick={() => setDisconnecting(true)}
                                    sx={{ textTransform: 'none' }}
                                >
                                    Disconnect
                                </Button>
                            )}
                        </>
                    )}
                </Box>
            )}
            {conn && !configured && !orgAdmin && (
                <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mb: 2 }}>
                    An org admin has to connect Azure DevOps first.
                </Typography>
            )}

            {isLoading && <Skeleton variant="rectangular" height={64} sx={{ borderRadius: '8px' }} />}
            {error && <Alert severity="error">{errText(error, 'Could not load the sources')}</Alert>}
            {sources?.length === 0 && (
                <Typography sx={{ py: 4, textAlign: 'center', fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                    No Azure DevOps sources yet.
                </Typography>
            )}

            {sources?.map((s) => (
                <Box
                    key={s.id}
                    data-testid={`azdo-source-${s.id}`}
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
                            <Chip label={s.azdo_project_name} size="small" sx={{ fontSize: 11 }} />
                            <Typography component="span" sx={{ fontSize: 13, fontFamily: MONO, overflowWrap: 'anywhere' }}>
                                {s.area_path}
                            </Typography>
                            {s.work_item_types.map((t) => (
                                <Chip key={t} label={t} size="small" variant="outlined" sx={{ fontSize: 11 }} />
                            ))}
                            {s.repo_ids.map((id) => (
                                <Chip key={id} label={repoName(id)} size="small" sx={{ fontSize: 11 }} />
                            ))}
                        </Box>
                        <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60, mt: 1 }}>
                            {workflowName(s.workflow_id) ?? 'No workflow: Tasks stay Draft'} · Done sets {s.done_state} ·
                            Syncs as {s.owner_name ?? 'nobody'}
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

            {connecting && <ConnectDialog current={conn?.org_url ?? ''} onClose={() => setConnecting(false)} />}
            {(adding || editing) && (
                <SourceDialog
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
                body="Atlas stops importing work items that match it. Tasks it already created stay."
                confirmLabel="Delete"
                tone="destructive"
                busy={remove.isPending}
                onCancel={() => setRemoving(null)}
                onConfirm={() => void confirmRemove()}
            />
            <ConfirmActionModal
                open={disconnecting}
                title="Disconnect Azure DevOps?"
                body="Every project's Azure DevOps sources stop syncing until an org admin connects a token again. The sources stay."
                confirmLabel="Disconnect"
                tone="destructive"
                busy={clearKey.isPending}
                onCancel={() => setDisconnecting(false)}
                onConfirm={() => void confirmDisconnect()}
            />
        </Box>
    );
}

function ConnectDialog({ current, onClose }: { current: string; onClose: () => void }) {
    const setKey = useSetAzdoKey();
    const toast = useToast();
    const [orgUrl, setOrgUrl] = useState(current);
    const [token, setToken] = useState('');
    const [error, setError] = useState<string | null>(null);

    async function save() {
        setError(null);
        try {
            await setKey.mutateAsync({ orgUrl: orgUrl.trim(), token: token.trim() });
            toast.show({ message: 'Azure DevOps connected' });
            onClose();
        } catch (e) {
            setError(errText(e, 'Could not save the token'));
        }
    }

    return (
        <Dialog open onClose={setKey.isPending ? undefined : onClose} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontSize: 18, fontWeight: 600 }}>Connect Azure DevOps</DialogTitle>
            <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <TextField
                    label="Organization URL"
                    value={orgUrl}
                    onChange={(e) => setOrgUrl(e.target.value)}
                    placeholder="https://dev.azure.com/your-org"
                    helperText="https://dev.azure.com/<organization> or https://<organization>.visualstudio.com"
                    fullWidth
                    autoFocus
                    sx={{ mt: 1 }}
                />
                <TextField
                    label="Personal access token"
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    helperText="Needs Work Items (Read & write) and Project and Team (Read). Comments appear as its owner."
                    fullWidth
                />
                {error && <Alert severity="error">{error}</Alert>}
            </DialogContent>
            <DialogActions sx={{ px: 6, pb: 4, gap: 2 }}>
                <Button variant="outlined" onClick={onClose} disabled={setKey.isPending}>
                    Cancel
                </Button>
                <Button
                    variant="contained"
                    onClick={() => void save()}
                    disabled={!orgUrl.trim() || !token.trim() || setKey.isPending}
                >
                    {setKey.isPending ? 'Saving…' : 'Connect'}
                </Button>
            </DialogActions>
        </Dialog>
    );
}

function SourceDialog({ projectId, source, onClose }: { projectId: string; source: IAzdoSource | null; onClose: () => void }) {
    const { data: repos = [] } = useProjectRepos(projectId);
    const { data: workflows = [] } = useWorkflows();
    const projects = useAzdoProjects(projectId, !source);
    const create = useCreateAzdoSource(projectId);
    const update = useUpdateAzdoSource(projectId);
    const toast = useToast();
    const [azdoProjectId, setAzdoProjectId] = useState('');
    const effectiveProject = source?.azdo_project_id ?? (azdoProjectId || projects.data?.[0]?.id || '');
    const [types, setTypes] = useState<string[]>(source?.work_item_types ?? DEFAULT_TYPES);
    // Null until the user picks: the area defaults to the project's root, the done state to Closed (or the first state).
    const [area, setArea] = useState<string | null>(source?.area_path ?? null);
    const [doneState, setDoneState] = useState<string | null>(source?.done_state ?? null);
    const areas = useAzdoAreas(projectId, effectiveProject);
    const states = useAzdoStates(projectId, effectiveProject, types);
    // Null until the user picks: pre-filled with every repo (as the Linear dialog is), even when repos load after opening.
    const [repoIds, setRepoIds] = useState<string[] | null>(source?.repo_ids ?? null);
    const [workflowId, setWorkflowId] = useState(source?.workflow_id ?? '');
    const [error, setError] = useState<string | null>(null);

    const options = workflows.filter((w) => w.input_kind === 'item' && (!w.project_id || w.project_id === projectId));
    const busy = create.isPending || update.isPending;
    const effectiveArea = area ?? areas.data?.[0] ?? '';
    const stateList = states.data ?? [];
    const effectiveDone = doneState ?? (stateList.includes(DEFAULT_DONE) ? DEFAULT_DONE : (stateList[0] ?? ''));
    const effectiveRepos = repoIds ?? repos.map((r) => r.id);
    const areaOptions = [...new Set([...(area ? [area] : []), ...(areas.data ?? [])])];
    const stateOptions = [...new Set([...(effectiveDone ? [effectiveDone] : []), ...stateList])];
    const canSave =
        types.length > 0 &&
        types.length <= 10 &&
        Boolean(effectiveArea) &&
        Boolean(effectiveDone) &&
        effectiveRepos.length > 0 &&
        Boolean(effectiveProject) &&
        !busy;

    async function save() {
        setError(null);
        const fields = {
            area_path: effectiveArea,
            work_item_types: types,
            done_state: effectiveDone,
            workflow_id: workflowId || null,
            repo_ids: effectiveRepos,
        };
        try {
            if (source) await update.mutateAsync({ id: source.id, data: fields });
            else await create.mutateAsync({ azdo_project_id: effectiveProject, ...fields });
            toast.show({ message: source ? 'Source saved' : 'Source added' });
            onClose();
        } catch (e) {
            setError(errText(e, 'Could not save the source'));
        }
    }

    return (
        <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontSize: 18, fontWeight: 600 }}>
                {source ? 'Edit Azure DevOps source' : 'Add Azure DevOps source'}
            </DialogTitle>
            <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {!source && (
                    <TextField
                        select
                        label="Azure project"
                        value={effectiveProject}
                        onChange={(e) => {
                            setAzdoProjectId(e.target.value);
                            setArea(null);
                            setDoneState(null);
                        }}
                        fullWidth
                        disabled={projects.isLoading}
                        error={Boolean(projects.error)}
                        helperText={projects.error ? errText(projects.error, 'Could not load the projects') : undefined}
                        sx={{ mt: 1 }}
                    >
                        {(projects.data ?? []).map((p) => (
                            <MenuItem key={p.id} value={p.id}>
                                {p.name}
                            </MenuItem>
                        ))}
                    </TextField>
                )}
                <TextField
                    select
                    label="Area path"
                    value={effectiveArea}
                    onChange={(e) => setArea(e.target.value)}
                    fullWidth
                    disabled={areas.isLoading}
                    error={Boolean(areas.error)}
                    helperText={
                        areas.error
                            ? errText(areas.error, 'Could not load the areas')
                            : 'Work items under this area (and its children) are imported.'
                    }
                >
                    {areaOptions.map((a) => (
                        <MenuItem key={a} value={a} sx={{ fontFamily: MONO, fontSize: 13 }}>
                            {a}
                        </MenuItem>
                    ))}
                </TextField>
                <Autocomplete
                    multiple
                    freeSolo
                    options={DEFAULT_TYPES}
                    value={types}
                    onChange={(_, v) => {
                        setTypes([...new Set(v.map((x) => x.trim()).filter(Boolean))]);
                        setDoneState(null);
                    }}
                    renderValue={(v, getProps) =>
                        v.map((t, i) => {
                            const { key, ...p } = getProps({ index: i });
                            return <Chip key={key} label={t} size="small" {...p} />;
                        })
                    }
                    renderInput={(params) => (
                        <TextField
                            {...params}
                            label="Work item types"
                            error={types.length === 0}
                            helperText={types.length === 0 ? 'Pick at least one work item type.' : 'As your process names them.'}
                        />
                    )}
                />
                <TextField
                    select
                    label="Done state"
                    value={effectiveDone}
                    onChange={(e) => setDoneState(e.target.value)}
                    fullWidth
                    disabled={states.isLoading}
                    error={Boolean(states.error)}
                    helperText={
                        states.error
                            ? errText(states.error, 'Could not load the states')
                            : 'Set on the work item when its Task is done; every type must have it.'
                    }
                >
                    {stateOptions.map((s) => (
                        <MenuItem key={s} value={s}>
                            {s}
                        </MenuItem>
                    ))}
                </TextField>
                <TextField
                    select
                    label="Repos"
                    value={effectiveRepos}
                    onChange={(e) =>
                        setRepoIds(
                            typeof e.target.value === 'string'
                                ? e.target.value.split(',')
                                : (e.target.value as unknown as string[])
                        )
                    }
                    slotProps={{ select: { multiple: true } }}
                    fullWidth
                    error={effectiveRepos.length === 0}
                    helperText={
                        effectiveRepos.length === 0
                            ? 'Pick at least one repo: an imported Task needs a repo to work on.'
                            : 'The repos these Tasks work on; the first holds the Task-wide files.'
                    }
                >
                    {repos.map((r) => (
                        <MenuItem key={r.id} value={r.id}>
                            {r.name}
                        </MenuItem>
                    ))}
                </TextField>
                <TextField select label="Workflow" value={workflowId} onChange={(e) => setWorkflowId(e.target.value)} fullWidth>
                    <MenuItem value="">No workflow (leave Tasks as Draft)</MenuItem>
                    {options.map((w) => (
                        <MenuItem key={w.id} value={w.id}>
                            {w.name}
                        </MenuItem>
                    ))}
                </TextField>
                {error && <Alert severity="error">{error}</Alert>}
            </DialogContent>
            <DialogActions sx={{ px: 6, pb: 4, gap: 2 }}>
                <Button variant="outlined" onClick={onClose} disabled={busy}>
                    Cancel
                </Button>
                <Button variant="contained" onClick={() => void save()} disabled={!canSave}>
                    {busy ? 'Saving…' : source ? 'Save' : 'Add source'}
                </Button>
            </DialogActions>
        </Dialog>
    );
}
