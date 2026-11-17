import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import Dialog from '@mui/material/Dialog';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import IconButton from '@mui/material/IconButton';
import Alert from '@mui/material/Alert';
import LinearProgress from '@mui/material/LinearProgress';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { GIT_PROVIDER_LABELS } from '@atlas/shared';
import type { ConnectError } from '../../api/api.js';
import { useCredentials } from '../../hooks/useCredentials.js';
import { useCloneJob } from '../../hooks/useCloneJob.js';
import { newJobId } from '../../hooks/sse-hub.js';
import { useCloneProjectRepo, useConnectProjectRepo } from '../../hooks/useProjectRepos.js';
import { useToast } from '../../hooks/useToast.js';
import { useSettings } from '../../hooks/useSettings.js';
import { gitProviderOf, githubRepoUrlRe, repoUrlRe } from '../../utils/githubUrls.js';
import { api } from '../../api/api.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { FolderPicker } from '../../components/FolderPicker.js';
import { FormHeading } from '../../components/FormHeading.js';
import {
    ConnectErrorDetails,
    CredentialSelect,
    LABEL_SX,
    inputSx,
} from '../projects/RepoFormParts.js';

const MONO = '"JetBrains Mono", monospace';
// Mirrors RepoNameSchema: the name is the repo's folder in a multi-repo workspace.
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

type Mode = 'clone' | 'connect';

// git's "Receiving objects:  42% (…)" progress, the newest one, for a determinate bar.
function receivePercent(lines: string[]): number | null {
    for (let i = lines.length - 1; i >= 0; i--) {
        const m = lines[i]!.match(/Receiving objects:\s+(\d+)%/);
        if (m) return Number(m[1]);
    }
    return null;
}

interface Props {
    projectId: string;
    onClose: () => void;
}

// The URL's last path segment, without `.git`.
function slugFromUrl(url: string): string {
    const repo =
        url
            .trim()
            .replace(/\/+$/, '')
            .replace(/\.git$/i, '')
            .split('/')
            .pop() ?? '';
    return repo
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40);
}

/** Mounted only while open, so every open starts from a blank form. */
export function AddRepoDialog({ projectId, onClose }: Props) {
    const navigate = useNavigate();
    const qc = useQueryClient();
    const toast = useToast();
    const { data: credentials = [] } = useCredentials();
    const settingsQuery = useSettings();
    const settings = settingsQuery.data;
    // Until settings answer the hosts are unknown: a GitLab URL would read as
    // generic. A failed load falls back to the defaults below.
    const hostsKnown = !settingsQuery.isPending;
    const host = settings?.github_host ?? 'github.com';
    const gitlabHost = settings?.gitlab_host ?? '';
    const dcHost = settings?.bitbucket_dc_host ?? null;
    const cloneRepo = useCloneProjectRepo(projectId);
    const connectRepo = useConnectProjectRepo(projectId);

    const [mode, setMode] = useState<Mode>('clone');
    const [repoUrl, setRepoUrl] = useState('');
    const [nameChoice, setNameChoice] = useState<string | null>(null);
    const [credentialChoice, setCredentialChoice] = useState<string | null>(null);
    const [defaultBranch, setDefaultBranch] = useState('main');
    const [folder, setFolder] = useState('');
    const [cloneId, setCloneId] = useState<string | null>(null);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [connectError, setConnectError] = useState<ConnectError | null>(null);
    const job = useCloneJob(cloneId);
    const terminalRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (terminalRef.current) terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }, [job.lines.length]);
    const percent = useMemo(() => receivePercent(job.lines), [job.lines]);

    const trimmedUrl = repoUrl.trim();
    const provider = gitProviderOf(trimmedUrl, {
        github_host: host,
        gitlab_host: gitlabHost,
        bitbucket_dc_host: dcHost,
    });
    // GitHub keeps its exact <owner>/<repo> shape; the other providers' path rules live on the server.
    const shapeValid = (provider === 'github' ? githubRepoUrlRe(host) : repoUrlRe).test(trimmedUrl);
    // The provider (caption, credential list, submit) waits for the hosts; the name does not.
    const urlValid = hostsKnown && shapeValid;
    // The server refuses a credential of another provider, so offer only this URL's.
    const offered = urlValid ? credentials.filter((c) => c.host === provider) : credentials;
    const name = nameChoice ?? (shapeValid ? slugFromUrl(trimmedUrl) : '');
    const credentialId = offered.find((c) => c.id === credentialChoice)?.id ?? offered[0]?.id ?? '';
    const userinfo = /^https:\/\/([^/@?#\s:]+)[^/@?#\s]*@/i.exec(trimmedUrl)?.[1];
    const cloning = cloneId !== null && job.status === 'cloning';
    const busy = cloning || cloneRepo.isPending || connectRepo.isPending;
    const nameInvalid = name !== '' && !NAME_RE.test(name);
    const canSubmit =
        NAME_RE.test(name) &&
        urlValid &&
        credentialId !== '' &&
        (mode === 'clone' ? defaultBranch.trim() !== '' : folder.trim() !== '') &&
        !busy;

    useEffect(() => {
        if (job.status !== 'ready') return;
        void qc.invalidateQueries({ queryKey: ['projects', projectId, 'repos'] });
        toast.show({ message: `Repo added — ${job.repo?.name ?? name}` });
        onClose();
        // Keyed on the status alone: it fires once per finished clone, and
        // closing unmounts the dialog.
    }, [job.status]);

    function manageCredentials() {
        onClose();
        navigate('/admin/credentials');
    }

    function handleFolderChange(next: string) {
        setFolder(next);
        // Best-effort: fill the URL from the folder's origin.
        if (!next.trim()) return;
        void api.projects
            .folderOrigin(next.trim())
            .then(({ origin }) => {
                if (origin) setRepoUrl(origin);
            })
            .catch(() => {});
    }

    async function submit() {
        setSubmitError(null);
        setConnectError(null);
        try {
            if (mode === 'clone') {
                // Subscribe (via useCloneJob) before the POST: a fast clone's
                // clone_completed can land before the response does.
                const id = newJobId();
                setCloneId(id);
                try {
                    await cloneRepo.mutateAsync({
                        name,
                        repo_url: repoUrl.trim(),
                        credential_id: credentialId,
                        default_branch: defaultBranch.trim(),
                        clone_id: id,
                    });
                } catch (e) {
                    setCloneId(null);
                    throw e;
                }
                return;
            }
            const res = await connectRepo.mutateAsync({
                name,
                folder_path: folder.trim(),
                repo_url: repoUrl.trim(),
                credential_id: credentialId,
            });
            if (res.ok) {
                toast.show({ message: `Repo added — ${name}` });
                onClose();
            } else if ('error_kind' in res.body) {
                setConnectError(res.body);
            } else {
                setSubmitError('error' in res.body ? res.body.error : 'Could not add the repo');
            }
        } catch (e) {
            setSubmitError(e instanceof Error ? e.message : 'Could not add the repo');
        }
    }

    return (
        <Dialog
            aria-labelledby="add-repo-title"
            open
            onClose={busy ? undefined : onClose}
            // Wide while cloning, so git's long lines fit the log.
            maxWidth={cloneId ? 'md' : 'sm'}
            fullWidth
            PaperProps={{
                sx: {
                    borderRadius: '14px',
                    m: { xs: 2, sm: 4 },
                    maxHeight: { xs: 'calc(100% - 32px)', sm: 'calc(100% - 64px)' },
                },
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, p: 4, pb: 0 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <FormHeading id="add-repo-title">Add repo</FormHeading>
                    <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60, mt: 0.5 }}>
                        Tasks in this project can then pick it alongside the others.
                    </Typography>
                </Box>
                <IconButton onClick={onClose} size="small" disabled={busy} aria-label="Close">
                    <CloseRounded sx={{ color: ATLAS_PALETTE.slate60 }} />
                </IconButton>
            </Box>

            <Box sx={{ p: 4 }}>
                {connectError ? (
                    <ConnectErrorDetails error={connectError} folder={folder} repoUrl={repoUrl} />
                ) : cloneId ? (
                    <>
                        {job.status === 'error' ? (
                            <Alert severity="error" sx={{ mb: 2 }}>
                                {job.errorDetail}
                            </Alert>
                        ) : (
                            <LinearProgress
                                {...(percent !== null && job.status === 'cloning'
                                    ? { variant: 'determinate', value: percent }
                                    : {})}
                                sx={{ mb: 2 }}
                            />
                        )}
                        <Typography
                            sx={{
                                fontSize: 11,
                                fontWeight: 600,
                                letterSpacing: '0.06em',
                                textTransform: 'uppercase',
                                color: ATLAS_PALETTE.slate60,
                                mb: 1,
                            }}
                        >
                            git · live output
                        </Typography>
                        <Box
                            ref={terminalRef}
                            data-testid="clone-log"
                            sx={{
                                bgcolor: ATLAS_PALETTE.terminalBg,
                                color: ATLAS_PALETTE.terminalFgOk,
                                fontFamily: MONO,
                                fontSize: 12,
                                lineHeight: 1.6,
                                borderRadius: '8px',
                                p: 3,
                                height: { xs: 240, sm: 320 },
                                overflow: 'auto',
                                // One git line per row; scroll sideways rather than wrap.
                                whiteSpace: 'pre',
                            }}
                        >
                            {job.lines.length > 0 ? job.lines.slice(-500).join('\n') : 'Cloning…'}
                        </Box>
                    </>
                ) : (
                    <>
                        <ToggleButtonGroup
                            exclusive
                            fullWidth
                            size="small"
                            value={mode}
                            onChange={(_, next: Mode | null) => next && setMode(next)}
                            sx={{ mb: 3, '& .MuiToggleButton-root': { textTransform: 'none' } }}
                        >
                            <ToggleButton value="clone">Clone fresh</ToggleButton>
                            <ToggleButton value="connect">Use existing folder</ToggleButton>
                        </ToggleButtonGroup>

                        {mode === 'connect' && (
                            <>
                                <Typography sx={LABEL_SX}>Existing folder</Typography>
                                <Box sx={{ mb: 3 }}>
                                    <FolderPicker
                                        ariaLabel="Existing folder"
                                        value={folder}
                                        onChange={handleFolderChange}
                                        size="small"
                                        textFieldSx={inputSx}
                                    />
                                </Box>
                            </>
                        )}

                        <TextField
                            fullWidth
                            size="small"
                            required
                            label="Repository URL"
                            value={repoUrl}
                            onChange={(e) => setRepoUrl(e.target.value)}
                            placeholder={`https://${host}/acme/orion-web.git`}
                            error={userinfo !== undefined}
                            helperText={
                                userinfo !== undefined
                                    ? `Remove "${userinfo}@" from the URL: Atlas signs in with the credential.`
                                    : mode === 'clone'
                                      ? `HTTPS. ${host},${gitlabHost ? ` ${gitlabHost},` : ''} bitbucket.org${dcHost ? ` and ${dcHost}` : ''} get pull requests; any other host is push only.`
                                      : "We verify this matches the folder's remote."
                            }
                            sx={{ mb: urlValid ? 1 : 3 }}
                        />
                        {urlValid && (
                            <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60, mb: 3 }}>
                                {provider === 'generic'
                                    ? 'Generic git: push only (no pull requests)'
                                    : GIT_PROVIDER_LABELS[provider]}
                            </Typography>
                        )}

                        <Box
                            sx={{
                                display: 'grid',
                                gridTemplateColumns: {
                                    xs: '1fr',
                                    md: mode === 'clone' ? '1fr 1fr' : '1fr',
                                },
                                gap: 3,
                                mb: 3,
                            }}
                        >
                            <TextField
                                fullWidth
                                size="small"
                                required
                                label="Name"
                                value={name}
                                onChange={(e) => setNameChoice(e.target.value)}
                                error={nameInvalid}
                                helperText={
                                    nameInvalid
                                        ? 'Lowercase letters, digits and dashes (max 40).'
                                        : "The repo's folder in a Task's workspace."
                                }
                                slotProps={{ htmlInput: { style: { fontFamily: MONO } } }}
                            />
                            {mode === 'clone' && (
                                <TextField
                                    fullWidth
                                    size="small"
                                    label="Default branch"
                                    value={defaultBranch}
                                    onChange={(e) => setDefaultBranch(e.target.value)}
                                />
                            )}
                        </Box>

                        <CredentialSelect
                            credentials={offered}
                            value={credentialId}
                            onChange={setCredentialChoice}
                            onManage={manageCredentials}
                            githubHost={host}
                            {...(urlValid && {
                                emptyMessage: `Add a ${GIT_PROVIDER_LABELS[provider]} credential in Admin → Service credentials first.`,
                            })}
                        />
                    </>
                )}

                {submitError && (
                    <Alert severity="error" sx={{ mt: 2 }}>
                        {submitError}
                    </Alert>
                )}

                <Box sx={{ mt: 3, display: 'flex', justifyContent: 'flex-end', gap: 2 }}>
                    <Button
                        onClick={onClose}
                        disabled={busy}
                        sx={{ textTransform: 'none', color: ATLAS_PALETTE.slate60 }}
                    >
                        Cancel
                    </Button>
                    {connectError ? (
                        <Button
                            variant="outlined"
                            onClick={() => setConnectError(null)}
                            sx={{ textTransform: 'none' }}
                        >
                            Edit details
                        </Button>
                    ) : job.status === 'error' ? (
                        <Button
                            variant="outlined"
                            onClick={() => setCloneId(null)}
                            sx={{ textTransform: 'none' }}
                        >
                            Edit details
                        </Button>
                    ) : (
                        !cloneId && (
                            <Button
                                variant="contained"
                                onClick={() => void submit()}
                                disabled={!canSubmit}
                                sx={{
                                    textTransform: 'none',
                                    fontWeight: 600,
                                    bgcolor: ATLAS_PALETTE.green,
                                    boxShadow: 'none',
                                    '&:hover': {
                                        bgcolor: ATLAS_PALETTE.greenDark,
                                        boxShadow: 'none',
                                    },
                                }}
                            >
                                {mode === 'clone' ? 'Clone repo' : 'Verify & add'}
                            </Button>
                        )
                    )}
                </Box>
            </Box>
        </Dialog>
    );
}
