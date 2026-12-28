import { Suspense, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Skeleton from '@mui/material/Skeleton';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import AddRounded from '@mui/icons-material/AddRounded';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import EditRounded from '@mui/icons-material/EditRounded';
import FolderOpenRounded from '@mui/icons-material/FolderOpenRounded';
import RefreshRounded from '@mui/icons-material/RefreshRounded';
import SourceRounded from '@mui/icons-material/SourceRounded';
import { GIT_PROVIDER_LABELS, type IProject, type IProjectRepo } from '@atlas/shared';
import { api } from '../../api/api.js';
import {
    useProjectRepos,
    useRemoveProjectRepo,
    useUpdateProjectRepo,
} from '../../hooks/useProjectRepos.js';
import { RetryAlert } from '../../components/ApiErrorAlert.js';
import { useToast } from '../../hooks/useToast.js';
import { useCredentials } from '../../hooks/useCredentials.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useSettings } from '../../hooks/useSettings.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { CloneStatusChip } from '../../components/CloneStatusChip.js';
import { ConfirmActionModal } from '../../components/ConfirmActionModal.js';
import { RowActionMenu } from '../../components/RowActionMenu.js';
import { RecloneProjectModal } from '../projects/RecloneProjectModal.js';
import { lazyNamed } from '../../utils/lazyNamed.js';

// Lazy: the dialog and its folder picker load when someone adds a repo.
const AddRepoDialog = lazyNamed(() => import('./AddRepoDialog.js'), 'AddRepoDialog');
import { useProjectRole } from '../../hooks/useTeam.js';
import { CredentialSelect } from '../projects/RepoFormParts.js';
import { safeHref } from '../../utils/safeHref.js';

const MONO = '"JetBrains Mono", monospace';

function repoLabel(url: string): string {
    return url.replace(/^https?:\/\//, '').replace(/\.git\/?$/, '');
}

interface Props {
    project: IProject;
    displayId: string;
}

/** ADR 0018 — the project's repos. All equal; every one can be removed. */
export function ProjectReposCard({ project, displayId }: Props) {
    const projectId = project.id;
    const { data: repos, isLoading, error, refetch } = useProjectRepos(projectId);
    const remove = useRemoveProjectRepo(projectId);
    const toast = useToast();
    // Repos are project settings (admins); members may open their checkout.
    const { canWrite, canAdmin } = useProjectRole(projectId);
    const [adding, setAdding] = useState(false);
    const [editing, setEditing] = useState<IProjectRepo | null>(null);
    const [removing, setRemoving] = useState<IProjectRepo | null>(null);
    const [recloning, setRecloning] = useState<IProjectRepo | null>(null);

    async function confirmRemove() {
        if (!removing) return;
        try {
            await remove.mutateAsync(removing.id);
            toast.show({ message: `Removed ${removing.name}` });
        } catch (e) {
            toast.show({ message: e instanceof Error ? e.message : 'Could not remove the repo' });
        }
        setRemoving(null);
    }

    async function openFolder(repo: IProjectRepo) {
        try {
            const res = await api.projects.reveal(projectId, repo.id);
            toast.show({ message: `Opened in ${res.opened_in}`, detail: res.path });
        } catch (e) {
            toast.show({
                message: 'Could not open folder',
                detail: e instanceof Error ? e.message : 'Unknown error',
            });
        }
    }

    return (
        <Box
            sx={{
                background: ATLAS_PALETTE.white,
                border: `1px solid ${ATLAS_PALETTE.slate10}`,
                borderRadius: '12px',
                p: 4,
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, mb: 3 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography
                        sx={{
                            fontSize: 16,
                            fontWeight: 600,
                            color: ATLAS_PALETTE.slate,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 1,
                        }}
                    >
                        <SourceRounded sx={{ fontSize: 20, color: ATLAS_PALETTE.brandBlue }} />
                        Repositories
                    </Typography>
                    <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mt: 0.5 }}>
                        A Task works on the repos it picks; each gets its own checkout on the
                        Task&apos;s branch. Every repo carries its own branch, credential and setup
                        scripts — the scripts live on the Setup tab.
                    </Typography>
                </Box>
                {canAdmin && (
                    <Button
                        variant="outlined"
                        size="small"
                        startIcon={<AddRounded />}
                        onClick={() => setAdding(true)}
                        sx={{ textTransform: 'none', flexShrink: 0 }}
                    >
                        Add repo
                    </Button>
                )}
            </Box>

            {isLoading && (
                <Skeleton variant="rectangular" height={64} sx={{ borderRadius: '8px' }} />
            )}
            {error && !repos && (
                <RetryAlert
                    error={error}
                    label="Could not load the repos"
                    onRetry={() => void refetch()}
                />
            )}

            {repos?.length === 0 && (
                <Box sx={{ py: 5, textAlign: 'center' }}>
                    <Typography sx={{ fontSize: 14, fontWeight: 600, color: ATLAS_PALETTE.slate }}>
                        No repos yet
                    </Typography>
                    <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mt: 0.5 }}>
                        Add a repo to give this project&apos;s Tasks something to check out.
                    </Typography>
                </Box>
            )}

            {repos?.map((repo) => (
                <Box
                    key={repo.id}
                    data-testid={`repo-row-${repo.name}`}
                    sx={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 2,
                        py: 2,
                        borderTop: `1px solid ${ATLAS_PALETTE.slate06}`,
                        '&:first-of-type': { borderTop: 0 },
                    }}
                >
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Box
                            sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}
                        >
                            <Typography
                                sx={{
                                    fontFamily: MONO,
                                    fontSize: 13,
                                    fontWeight: 600,
                                    color: ATLAS_PALETTE.slate,
                                }}
                            >
                                {repo.name}
                            </Typography>
                            <Chip
                                label={repo.default_branch}
                                size="small"
                                sx={{ fontFamily: MONO, fontSize: 11 }}
                            />
                            {repo.max_concurrent_tasks > 1 && (
                                <Typography
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 11,
                                        color: ATLAS_PALETTE.slate60,
                                    }}
                                >
                                    up to {repo.max_concurrent_tasks} Tasks at once
                                </Typography>
                            )}
                            <CloneStatusChip status={repo.clone_status} />
                            {repo.provider === 'generic' && <GenericGitChip />}
                        </Box>
                        {repo.git_url && (
                            <Box
                                component="a"
                                href={safeHref(repo.git_url)}
                                target="_blank"
                                rel="noopener noreferrer"
                                sx={{
                                    fontFamily: MONO,
                                    fontSize: 12,
                                    color: ATLAS_PALETTE.brandBlue,
                                    textDecoration: 'none',
                                    '&:hover': { textDecoration: 'underline' },
                                }}
                            >
                                {repoLabel(repo.git_url)}
                            </Box>
                        )}
                    </Box>
                    {canWrite && (
                        <RowActionMenu
                            ariaLabel={`Actions for ${repo.name}`}
                            items={[
                                ...(canAdmin
                                    ? [
                                          {
                                              label: 'Edit',
                                              icon: <EditRounded fontSize="small" />,
                                              onClick: () => setEditing(repo),
                                          },
                                          // A linked repo has no server clone to pull into.
                                          ...(repo.git_path
                                              ? [
                                                    {
                                                        label: 'Pull from remote…',
                                                        icon: <RefreshRounded fontSize="small" />,
                                                        onClick: () => setRecloning(repo),
                                                    },
                                                ]
                                              : []),
                                      ]
                                    : []),
                                {
                                    label: 'Open folder',
                                    icon: <FolderOpenRounded fontSize="small" />,
                                    onClick: () => void openFolder(repo),
                                },
                                ...(canAdmin
                                    ? [
                                          {
                                              label: 'Remove',
                                              icon: <DeleteOutlineRounded fontSize="small" />,
                                              onClick: () => setRemoving(repo),
                                              danger: true,
                                              dividerAbove: true,
                                          },
                                      ]
                                    : []),
                            ]}
                        />
                    )}
                </Box>
            ))}

            {adding && (
                <Suspense fallback={null}>
                    <AddRepoDialog projectId={projectId} onClose={() => setAdding(false)} />
                </Suspense>
            )}
            {editing && (
                <EditRepoDialog
                    projectId={projectId}
                    repo={editing}
                    onClose={() => setEditing(null)}
                />
            )}
            {recloning && (
                <RecloneProjectModal
                    open
                    project={project}
                    repo={recloning}
                    displayId={displayId}
                    onClose={() => setRecloning(null)}
                />
            )}
            <ConfirmActionModal
                open={removing !== null}
                title={`Remove ${removing?.name ?? 'repo'}?`}
                body="Atlas stops using this repo and drops it from the project's Tasks. The folder stays on disk."
                confirmLabel="Remove"
                tone="destructive"
                busy={remove.isPending}
                onCancel={() => setRemoving(null)}
                onConfirm={() => void confirmRemove()}
            />
        </Box>
    );
}

/** A repo on a host with no pull-request support in Atlas. */
export function GenericGitChip() {
    return (
        <Chip
            label="Generic git: push only"
            size="small"
            variant="outlined"
            sx={{ fontSize: 11 }}
        />
    );
}

function EditRepoDialog({
    projectId,
    repo,
    onClose,
}: {
    projectId: string;
    repo: IProjectRepo;
    onClose: () => void;
}) {
    const update = useUpdateProjectRepo(projectId);
    const toast = useToast();
    const navigate = useNavigate();
    const { data: credentials = [] } = useCredentials();
    const githubHost = useSettings().data?.github_host ?? 'github.com';
    const isOrgAdmin = useCurrentUser()?.org_role === 'admin';
    const [branch, setBranch] = useState(repo.default_branch);
    const [credentialId, setCredentialId] = useState(repo.credential_id ?? '');
    // F4: the server refuses a credential of another provider, so say what to do.
    const mismatched = credentials.find((c) => c.id === repo.credential_id);
    const mismatch =
        mismatched !== undefined && mismatched.host !== repo.provider ? mismatched : null;
    // A mismatched current credential is not in the list; show none rather than an unknown id.
    const shownCredentialId = mismatch && credentialId === repo.credential_id ? '' : credentialId;
    const [limit, setLimit] = useState(String(repo.max_concurrent_tasks));
    const [template, setTemplate] = useState(repo.branch_url_template ?? '');
    const templateValue = template.trim() || null;
    const limitN = Number(limit);
    const limitValid =
        limit.trim() !== '' && Number.isInteger(limitN) && limitN >= 1 && limitN <= 10;

    async function save() {
        // Send the credential only when it changed, so a branch edit never
        // trips over a credential that was deleted since.
        const credentialChanged = credentialId !== '' && credentialId !== repo.credential_id;
        await update.mutateAsync({
            repoId: repo.id,
            data: {
                default_branch: branch.trim(),
                ...(credentialChanged ? { credential_id: credentialId } : {}),
                ...(limitN !== repo.max_concurrent_tasks ? { max_concurrent_tasks: limitN } : {}),
                ...(templateValue !== repo.branch_url_template
                    ? { branch_url_template: templateValue }
                    : {}),
            },
        });
        toast.show({ message: `Saved ${repo.name}` });
        onClose();
    }

    return (
        <Dialog open onClose={update.isPending ? undefined : onClose} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontWeight: 600 }}>
                Edit{' '}
                <Box component="span" sx={{ fontFamily: MONO }}>
                    {repo.name}
                </Box>
            </DialogTitle>
            <DialogContent>
                <TextField
                    fullWidth
                    size="small"
                    label="Default branch"
                    value={branch}
                    onChange={(e) => setBranch(e.target.value)}
                    sx={{ mt: 1 }}
                />
                <Box sx={{ mt: 2 }}>
                    {mismatch && (
                        <Alert severity="warning" sx={{ mb: 2 }}>
                            {mismatch.label} is a {GIT_PROVIDER_LABELS[mismatch.host]} credential,
                            but this is a {GIT_PROVIDER_LABELS[repo.provider]} repo. Pushes and pull
                            requests stop until you pick a {GIT_PROVIDER_LABELS[repo.provider]}{' '}
                            credential.
                        </Alert>
                    )}
                    <CredentialSelect
                        // The server refuses a credential of another provider, and a member a
                        // Generic one other than the repo's own (it fits any host).
                        credentials={credentials.filter(
                            (c) =>
                                c.host === repo.provider &&
                                (isOrgAdmin || c.host !== 'generic' || c.id === repo.credential_id)
                        )}
                        value={shownCredentialId}
                        onChange={setCredentialId}
                        onManage={() => {
                            onClose();
                            navigate('/admin/credentials');
                        }}
                        githubHost={githubHost}
                        emptyMessage={`Add a ${GIT_PROVIDER_LABELS[repo.provider]} credential in Admin → Service credentials first.`}
                    />
                </Box>
                {repo.provider === 'generic' && (
                    <TextField
                        fullWidth
                        size="small"
                        label="Branch link"
                        value={template}
                        onChange={(e) => setTemplate(e.target.value)}
                        placeholder="https://git.example.com/{owner}/{repo}/src/branch/{branch}"
                        helperText="Optional. Where a pushed branch opens on your git host. Without it Atlas shows only the branch name."
                        slotProps={{ htmlInput: { style: { fontFamily: MONO } } }}
                        sx={{ mt: 2 }}
                    />
                )}
                <TextField
                    fullWidth
                    size="small"
                    type="number"
                    label="Tasks at once"
                    value={limit}
                    onChange={(e) => setLimit(e.target.value)}
                    error={!limitValid}
                    helperText={
                        limitValid
                            ? 'How many Tasks may run in this repo at the same time. Each Task merges the default branch into its branch before its pull request; one that conflicts stops for its owner to resolve.'
                            : 'Enter a whole number from 1 to 10.'
                    }
                    sx={{ mt: 2 }}
                    slotProps={{
                        htmlInput: { min: 1, max: 10, step: 1 },
                    }}
                />
                <Typography sx={{ fontSize: 12.5, color: ATLAS_PALETTE.slate60, mt: 2 }}>
                    This repo&apos;s setup scripts live on the Setup tab.
                </Typography>
                {update.isError && (
                    <Alert severity="error" sx={{ mt: 2 }}>
                        {update.error instanceof Error ? update.error.message : 'Could not save'}
                    </Alert>
                )}
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2.5 }}>
                <Button
                    onClick={onClose}
                    disabled={update.isPending}
                    sx={{ textTransform: 'none' }}
                >
                    Cancel
                </Button>
                <Button
                    variant="contained"
                    onClick={() => void save().catch(() => {})}
                    disabled={!branch.trim() || !limitValid || update.isPending}
                    sx={{ textTransform: 'none', fontWeight: 600 }}
                >
                    {update.isPending ? 'Saving…' : 'Save'}
                </Button>
            </DialogActions>
        </Dialog>
    );
}
