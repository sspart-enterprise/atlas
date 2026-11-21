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
import type { IAsanaSource, IProject } from '@atlas/shared';
import {
    useAsanaConnection,
    useAsanaProjects,
    useAsanaSections,
    useAsanaSources,
    useClearAsanaToken,
    useCreateAsanaSource,
    useDeleteAsanaSource,
    useSetAsanaToken,
    useSyncAsana,
    useUpdateAsanaSource,
} from '../../hooks/useAsana.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useProjectRepos } from '../../hooks/useProjectRepos.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { useWorkflows } from '../../hooks/useWorkflows.js';
import { useToast } from '../../hooks/useToast.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { ConfirmActionModal } from '../../components/ConfirmActionModal.js';
import { RowActionMenu } from '../../components/RowActionMenu.js';

const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** A project's Asana sources (ADR 0053): one Asana project (+ section, tags) + repos + optional workflow per row, on the org's one token. */
export function ProjectAsanaCard({ project }: { project: IProject }) {
    const projectId = project.id;
    const { canAdmin } = useProjectRole(projectId);
    const orgAdmin = useCurrentUser()?.org_role === 'admin';
    const { data: conn } = useAsanaConnection();
    const { data: sources, isLoading, error } = useAsanaSources(projectId);
    const { data: repos = [] } = useProjectRepos(projectId);
    const { data: workflows = [] } = useWorkflows();
    const remove = useDeleteAsanaSource(projectId);
    const clearToken = useClearAsanaToken();
    const sync = useSyncAsana(projectId);
    const toast = useToast();
    const [connecting, setConnecting] = useState(false);
    const [disconnecting, setDisconnecting] = useState(false);
    const [adding, setAdding] = useState(false);
    const [editing, setEditing] = useState<IAsanaSource | null>(null);
    const [removing, setRemoving] = useState<IAsanaSource | null>(null);

    const configured = conn?.configured === true;
    const repoName = (id: string) => repos.find((r) => r.id === id)?.name ?? id;
    const workflowName = (id: string | null) => (id ? (workflows.find((w) => w.id === id)?.name ?? id) : null);
    const connectedLine = `Connected${conn?.workspace_name ? ` to ${conn.workspace_name}` : ''}${conn?.key_owner_name ? ` as ${conn.key_owner_name}` : ''}`;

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
            await clearToken.mutateAsync();
        } catch (e) {
            toast.show({ message: errText(e, 'Could not disconnect Asana') });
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
            data-testid="project-asana-card"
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
                    <Typography sx={{ fontSize: 16, fontWeight: 600, color: ATLAS_PALETTE.slate }}>Asana</Typography>
                    <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mt: 0.5 }}>
                        Incomplete tasks in an Asana project (or one of its sections) that carry every tag of a source
                        become Tasks. Atlas comments as the Task moves and completes the task at done.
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
                            Add Asana source
                        </Button>
                    </Box>
                )}
            </Box>

            {conn && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 3, flexWrap: 'wrap' }}>
                    <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate }}>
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
                    An org admin has to connect Asana first.
                </Typography>
            )}

            {isLoading && <Skeleton variant="rectangular" height={64} sx={{ borderRadius: '8px' }} />}
            {error && <Alert severity="error">{errText(error, 'Could not load the sources')}</Alert>}
            {sources?.length === 0 && (
                <Typography sx={{ py: 4, textAlign: 'center', fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                    No Asana sources yet.
                </Typography>
            )}

            {sources?.map((s) => (
                <Box
                    key={s.id}
                    data-testid={`asana-source-${s.id}`}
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
                            <Typography component="span" sx={{ fontSize: 13 }}>
                                {s.section_name ? `${s.asana_project_name} › ${s.section_name}` : s.asana_project_name}
                            </Typography>
                            {s.tags.map((t) => (
                                <Chip key={t} label={t} size="small" variant="outlined" sx={{ fontSize: 11 }} />
                            ))}
                            {s.repo_ids.map((id) => (
                                <Chip key={id} label={repoName(id)} size="small" sx={{ fontSize: 11 }} />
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
                            ariaLabel={`Actions for Asana source ${s.id}`}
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

            {connecting && <ConnectDialog onClose={() => setConnecting(false)} />}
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
                body="Atlas stops importing tasks that match it. Tasks it already created stay."
                confirmLabel="Delete"
                tone="destructive"
                busy={remove.isPending}
                onCancel={() => setRemoving(null)}
                onConfirm={() => void confirmRemove()}
            />
            <ConfirmActionModal
                open={disconnecting}
                title="Disconnect Asana?"
                body="Every project's Asana sources stop syncing until an org admin connects a token again. The sources stay."
                confirmLabel="Disconnect"
                tone="destructive"
                busy={clearToken.isPending}
                onCancel={() => setDisconnecting(false)}
                onConfirm={() => void confirmDisconnect()}
            />
        </Box>
    );
}

function ConnectDialog({ onClose }: { onClose: () => void }) {
    const setToken = useSetAsanaToken();
    const toast = useToast();
    const [token, setTokenText] = useState('');
    const [workspace, setWorkspace] = useState('');
    const [error, setError] = useState<string | null>(null);

    async function save() {
        setError(null);
        try {
            const ws = workspace.trim();
            await setToken.mutateAsync({ token: token.trim(), ...(ws ? { workspace_gid: ws } : {}) });
            toast.show({ message: 'Asana connected' });
            onClose();
        } catch (e) {
            setError(errText(e, 'Could not save the token'));
        }
    }

    return (
        <Dialog open onClose={setToken.isPending ? undefined : onClose} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontSize: 18, fontWeight: 600 }}>Connect Asana</DialogTitle>
            <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <TextField
                    label="Personal access token"
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(e) => setTokenText(e.target.value)}
                    helperText="An Asana personal access token from My settings → Apps → Developer apps. Comments appear as its owner."
                    fullWidth
                    autoFocus
                />
                {/* ponytail: a gid field, not a picker; a token in several workspaces is rare. List them if it is not. */}
                <TextField
                    label="Workspace ID (optional)"
                    autoComplete="off"
                    value={workspace}
                    onChange={(e) => setWorkspace(e.target.value)}
                    helperText="Leave empty to use the token's first workspace."
                    fullWidth
                />
                {error && <Alert severity="error">{error}</Alert>}
            </DialogContent>
            <DialogActions sx={{ px: 6, pb: 4, gap: 2 }}>
                <Button variant="outlined" onClick={onClose} disabled={setToken.isPending}>
                    Cancel
                </Button>
                <Button variant="contained" onClick={() => void save()} disabled={!token.trim() || setToken.isPending}>
                    {setToken.isPending ? 'Saving…' : 'Connect'}
                </Button>
            </DialogActions>
        </Dialog>
    );
}

function SourceDialog({ projectId, source, onClose }: { projectId: string; source: IAsanaSource | null; onClose: () => void }) {
    const { data: repos = [] } = useProjectRepos(projectId);
    const { data: workflows = [] } = useWorkflows();
    const projects = useAsanaProjects(projectId, !source);
    const create = useCreateAsanaSource(projectId);
    const update = useUpdateAsanaSource(projectId);
    const toast = useToast();
    const [asanaProject, setAsanaProject] = useState('');
    const [sectionGid, setSectionGid] = useState('');
    const [tags, setTags] = useState<string[]>(source?.tags ?? []);
    // Null until the user picks: pre-filled with every repo (as the Linear dialog is), even when repos load after opening.
    const [repoIds, setRepoIds] = useState<string[] | null>(source?.repo_ids ?? null);
    const [workflowId, setWorkflowId] = useState(source?.workflow_id ?? '');
    const [error, setError] = useState<string | null>(null);

    const effectiveProject = source ? '' : asanaProject || projects.data?.[0]?.gid || '';
    const sections = useAsanaSections(projectId, effectiveProject);
    const options = workflows.filter((w) => w.input_kind === 'item' && (!w.project_id || w.project_id === projectId));
    const busy = create.isPending || update.isPending;
    const effectiveRepos = repoIds ?? repos.map((r) => r.id);
    const tooLong = tags.filter((l) => l.length > 50);
    const canSave =
        tags.length <= 10 && tooLong.length === 0 && effectiveRepos.length > 0 && (source !== null || Boolean(effectiveProject)) && !busy;

    async function save() {
        setError(null);
        const wf = workflowId || null;
        try {
            if (source) await update.mutateAsync({ id: source.id, data: { tags, workflow_id: wf, repo_ids: effectiveRepos } });
            else
                await create.mutateAsync({
                    asana_project_gid: effectiveProject,
                    section_gid: sectionGid || null,
                    tags,
                    workflow_id: wf,
                    repo_ids: effectiveRepos,
                });
            toast.show({ message: source ? 'Source saved' : 'Source added' });
            onClose();
        } catch (e) {
            setError(errText(e, 'Could not save the source'));
        }
    }

    return (
        <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontSize: 18, fontWeight: 600 }}>{source ? 'Edit Asana source' : 'Add Asana source'}</DialogTitle>
            <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {!source && (
                    <>
                        <TextField
                            select
                            label="Asana project"
                            value={effectiveProject}
                            onChange={(e) => {
                                setAsanaProject(e.target.value);
                                setSectionGid('');
                            }}
                            fullWidth
                            disabled={projects.isLoading}
                            error={Boolean(projects.error)}
                            helperText={projects.error ? errText(projects.error, 'Could not load the projects') : undefined}
                        >
                            {(projects.data ?? []).map((p) => (
                                <MenuItem key={p.gid} value={p.gid}>
                                    {p.name}
                                </MenuItem>
                            ))}
                        </TextField>
                        <TextField
                            select
                            label="Section"
                            value={sectionGid}
                            onChange={(e) => setSectionGid(e.target.value)}
                            fullWidth
                            disabled={!effectiveProject || sections.isLoading}
                            error={Boolean(sections.error)}
                            helperText={sections.error ? errText(sections.error, 'Could not load the sections') : undefined}
                        >
                            <MenuItem value="">Any section</MenuItem>
                            {(sections.data ?? []).map((s) => (
                                <MenuItem key={s.gid} value={s.gid}>
                                    {s.name}
                                </MenuItem>
                            ))}
                        </TextField>
                    </>
                )}
                <Autocomplete
                    multiple
                    freeSolo
                    options={[] as string[]}
                    value={tags}
                    onChange={(_, v) => setTags(v.map((x) => x.trim()).filter(Boolean))}
                    renderValue={(v, getProps) =>
                        v.map((l, i) => {
                            const { key, ...p } = getProps({ index: i });
                            return <Chip key={key} label={l} size="small" {...p} />;
                        })
                    }
                    renderInput={(params) => (
                        <TextField
                            {...params}
                            label="Tags"
                            error={tooLong.length > 0 || tags.length > 10}
                            helperText={
                                tooLong.length > 0
                                    ? `A tag can be at most 50 characters: ${tooLong.join(', ')}`
                                    : tags.length > 10
                                      ? 'At most 10 tags.'
                                      : 'Optional: a task must carry all of these.'
                            }
                        />
                    )}
                />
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
