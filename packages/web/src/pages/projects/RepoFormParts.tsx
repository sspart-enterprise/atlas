import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Typography from '@mui/material/Typography';
import { GIT_PROVIDER_LABELS, type ICredential } from '@atlas/shared';
import type { ConnectError } from '../../api/api.js';
import { COLOR } from '../../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartButton } from '@sspart/ui/button';

// Form parts shared by the two ways a git repo enters Atlas: a new project
// (NewProjectModal) and a repo added to a project (AddRepoDialog).

const MONO = '"JetBrains Mono", monospace';

export const inputSx = {
    '& .MuiOutlinedInput-root': {
        fontSize: 14,
        '& fieldset': { borderColor: COLOR.border.base },
        '&:hover fieldset': { borderColor: COLOR.border.control },
        '&.Mui-focused fieldset': { borderColor: COLOR.brand.mark },
    },
};

export const LABEL_SX = {
    fontSize: 12,
    fontWeight: 500,
    color: COLOR.text.primary,
    mb: 0.75,
    display: 'block',
};
const HINT_SX = { fontSize: 11, color: COLOR.text.secondary, ml: 0.5 };

interface CredentialSelectProps {
    credentials: ICredential[];
    value: string;
    onChange: (id: string) => void;
    /** Leaves the form for Admin → Service credentials. */
    onManage: () => void;
    /** `github_host` from settings. */
    githubHost?: string;
    /** Shown instead of the picker when `credentials` is empty. */
    emptyMessage?: string;
}

export function CredentialSelect({
    credentials,
    value,
    onChange,
    onManage,
    githubHost = 'github.com',
    emptyMessage = 'No credentials saved yet. Add a Personal Access Token first.',
}: CredentialSelectProps) {
    return (
        <>
            <Typography sx={LABEL_SX}>
                Git credential
                <Box component="span" sx={HINT_SX}>
                    {credentials.length} saved ·{' '}
                    {/* A button, not an href-less <a>: Tab reaches it and Enter follows it. */}
                    <Link
                        component="button"
                        type="button"
                        onClick={onManage}
                        sx={{
                            color: COLOR.brand.fg,
                            fontSize: 'inherit',
                            verticalAlign: 'baseline',
                        }}
                    >
                        manage in Settings
                    </Link>
                </Box>
            </Typography>
            {credentials.length === 0 ? (
                <Alert
                    severity="warning"
                    icon={<SspartIcon
                        name='info'
                        size={24}
                        style={{
                            color: COLOR.warning.fg
                        }} />}
                    action={
                        <SspartButton tone='neutral' variant='ghost' size="small" onClick={onManage}>
                            Add credential →
                        </SspartButton>
                    }
                    sx={{
                        mb: 1.5,
                        bgcolor: 'rgba(199,83,47,.06)',
                        color: COLOR.text.primary,
                        '& .MuiAlert-message': { fontSize: 13 },
                    }}
                >
                    {emptyMessage}
                </Alert>
            ) : (
                <Select
                    fullWidth
                    size="small"
                    // The label above is a Typography, not an InputLabel: name the combobox.
                    inputProps={{ 'aria-label': 'Git credential' }}
                    value={value}
                    onChange={(e) => onChange(e.target.value as string)}
                    sx={{ ...inputSx, mb: 1.5 }}
                    renderValue={(id) => {
                        const c = credentials.find((x) => x.id === id);
                        if (!c) return <em>Pick a credential</em>;
                        return (
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                {c.host === 'github' && (
                                    <SspartIcon
                                        name='branch'
                                        size={16}
                                        style={{
                                            color: COLOR.text.secondary
                                        }} />
                                )}
                                <Typography
                                    sx={{
                                        fontSize: 13,
                                        color: COLOR.text.primary,
                                        fontWeight: 500,
                                    }}
                                >
                                    {GIT_PROVIDER_LABELS[c.host]} · {c.label}
                                </Typography>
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
                                    {c.kind === 'github_app' ? 'App' : 'PAT'}
                                </Box>
                            </Box>
                        );
                    }}
                >
                    {credentials.map((c) => (
                        <MenuItem key={c.id} value={c.id}>
                            <Box
                                sx={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 1,
                                    width: '100%',
                                }}
                            >
                                {c.host === 'github' && (
                                    <SspartIcon
                                        name='branch'
                                        size={16}
                                        style={{
                                            color: COLOR.text.secondary
                                        }} />
                                )}
                                <Box sx={{ flex: 1, minWidth: 0 }}>
                                    <Typography
                                        sx={{
                                            fontSize: 13,
                                            color: COLOR.text.primary,
                                            fontWeight: 500,
                                        }}
                                    >
                                        {GIT_PROVIDER_LABELS[c.host]} · {c.label}
                                    </Typography>
                                    <Typography
                                        sx={{
                                            fontFamily: MONO,
                                            fontSize: 11,
                                            color: COLOR.text.secondary,
                                        }}
                                    >
                                        {/* Only GitHub has its host here: the prop carries no other. */}
                                        {c.host === 'github' && `${githubHost} · `}
                                        {c.scope || 'repo'}
                                    </Typography>
                                </Box>
                            </Box>
                        </MenuItem>
                    ))}
                </Select>
            )}
        </>
    );
}

interface ConnectErrorDetailsProps {
    error: ConnectError;
    folder: string;
    repoUrl: string;
}

/** Why registering a local clone failed: headline, folder vs. URL, the checks, what to try. */
export function ConnectErrorDetails({ error, folder, repoUrl }: ConnectErrorDetailsProps) {
    return (
        <>
            <Alert
                severity="error"
                icon={<SspartIcon
                    name='alert'
                    size={24}
                    style={{
                        color: COLOR.error.fg
                    }} />}
                sx={{
                    bgcolor: 'rgba(220,38,38,.06)',
                    border: `1px solid rgba(220,38,38,.18)`,
                    color: COLOR.text.primary,
                    '& .MuiAlert-message': { fontSize: 13 },
                }}
            >
                <strong>
                    {error.error_kind === 'origin_mismatch' && 'Remote URL mismatch'}
                    {error.error_kind === 'auth_failed' && 'Credential cannot reach remote'}
                    {error.error_kind === 'credential_missing' && 'Credential not found'}
                    {error.error_kind === 'not_git' && 'Folder is not a git repository'}
                    {error.error_kind === 'missing_folder' && 'Folder does not exist'}
                    {error.error_kind === 'already_registered' && 'Folder already registered'}
                </strong>
                <Box sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.25 }}>
                    {error.error_kind === 'origin_mismatch' &&
                        "The folder you picked is a valid git repository, but its origin points somewhere else. Atlas won't register a project whose remote it can't verify."}
                    {error.error_kind === 'auth_failed' &&
                        'The credential you selected was rejected when we tried to ls-remote the URL. Check the PAT scope or pick a different credential.'}
                    {error.error_kind === 'credential_missing' &&
                        'The selected credential could not be loaded. Pick a different credential.'}
                    {error.error_kind === 'not_git' &&
                        "The folder you picked doesn't contain a .git directory. Pick a folder that was cloned with git."}
                    {error.error_kind === 'missing_folder' &&
                        'The folder path is not accessible. Pick a different folder.'}
                    {error.error_kind === 'already_registered' &&
                        `This folder is already registered as "${error.existing_project?.name ?? '—'}".`}
                </Box>
            </Alert>

            <Box
                sx={{
                    mt: 2,
                    border: `1px solid ${COLOR.border.base}`,
                    borderRadius: '10px',
                    overflow: 'hidden',
                }}
            >
                {[
                    ['Folder', folder, false],
                    ['You entered', repoUrl, false],
                    [
                        "Folder's origin",
                        error.folder_origin ?? '—',
                        error.error_kind === 'origin_mismatch',
                    ],
                    [
                        'HEAD',
                        error.head_branch && error.head_sha
                            ? `${error.head_branch} · ${error.head_sha}`
                            : '—',
                        false,
                    ],
                ].map(([k, v, dirty], i) => (
                    <Box
                        key={k as string}
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: '160px 1fr',
                            px: 1.5,
                            py: 1,
                            borderBottom: i < 3 ? `1px solid ${COLOR.border.base}` : 'none',
                            bgcolor: i % 2 === 0 ? COLOR.bg.elevated : COLOR.neutral.bg,
                        }}
                    >
                        <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                            {k as string}
                        </Typography>
                        <Typography
                            sx={{
                                fontFamily: MONO,
                                fontSize: 12,
                                color: dirty ? COLOR.error.fg : COLOR.text.primary,
                                fontWeight: dirty ? 600 : 400,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            {v as string}
                        </Typography>
                    </Box>
                ))}
            </Box>

            <Box sx={{ mt: 1.5, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                {[
                    {
                        ok: error.checks.folder_exists,
                        label: 'Folder exists',
                        detail: folder,
                    },
                    {
                        ok: error.checks.has_git,
                        label: 'Contains .git directory',
                        detail: '.git/HEAD readable',
                    },
                    {
                        ok: error.checks.ls_remote_ok,
                        label: 'Credential reaches remote',
                        detail: error.checks.ls_remote_ok ? 'ls-remote OK' : 'ls-remote failed',
                    },
                    {
                        ok: error.checks.origin_matches,
                        label: 'origin matches URL',
                        detail: error.folder_origin
                            ? `local remote points at ${error.folder_origin}`
                            : '',
                    },
                ].map((c) => (
                    <Box
                        key={c.label}
                        sx={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 1,
                            p: 1,
                            border: `1px solid ${c.ok ? COLOR.border.base : 'rgba(220,38,38,.25)'}`,
                            bgcolor: c.ok ? 'transparent' : 'rgba(220,38,38,.04)',
                            borderRadius: '8px',
                        }}
                    >
                        {c.ok ? (
                            <SspartIcon
                                name='check-circle'
                                size={18}
                                style={{
                                    color: COLOR.brand.fg
                                }} />
                        ) : (
                            <SspartIcon
                                name='alert'
                                size={18}
                                style={{
                                    color: COLOR.error.fg
                                }} />
                        )}
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                            <Typography
                                sx={{
                                    fontSize: 13,
                                    color: COLOR.text.primary,
                                    fontWeight: 500,
                                }}
                            >
                                {c.label}
                            </Typography>
                            {c.detail && (
                                <Typography
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 11,
                                        color: COLOR.text.secondary,
                                    }}
                                >
                                    {c.detail}
                                </Typography>
                            )}
                        </Box>
                    </Box>
                ))}
            </Box>

            <Box sx={{ mt: 1.5, p: 1.5, bgcolor: COLOR.neutral.bg, borderRadius: '8px' }}>
                <Typography
                    sx={{
                        fontSize: 10,
                        fontWeight: 600,
                        color: COLOR.text.secondary,
                        mb: 0.75
                    }}
                >
                    Try
                </Typography>
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                    {(error.error_kind === 'origin_mismatch'
                        ? [
                              "Update the entered URL to match the folder's origin",
                              'Or git remote set-url origin … in the folder, then retry',
                              'Or pick a different folder',
                          ]
                        : error.error_kind === 'auth_failed'
                          ? [
                                'Update the PAT scope in Admin → Service credentials',
                                'Pick a different credential',
                                'Verify the URL is reachable from your machine',
                            ]
                          : error.error_kind === 'already_registered'
                            ? [
                                  'Open the existing project from the list',
                                  'Or pick a different folder',
                              ]
                            : error.error_kind === 'not_git'
                              ? [
                                    'Pick a folder cloned with git',
                                    'Or use Clone on the server instead',
                                ]
                              : ['Pick a different folder', 'Verify the path still exists on disk']
                    ).map((t) => (
                        <Box key={t} sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                            <SspartIcon
                                name='circle'
                                size={14}
                                style={{
                                    color: COLOR.text.secondary
                                }} />
                            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                                {t}
                            </Typography>
                        </Box>
                    ))}
                </Box>
            </Box>
        </>
    );
}
