import { useEffect, useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Link from '@mui/material/Link';
import type { IRepoListing } from '@atlas/shared';
import { useCredentialRepos } from '../../hooks/useCredentials.js';
import { useGithubConnected, useMyGithubRepos } from '../../hooks/useConnections.js';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import { COLOR } from '../../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

import { SspartSkeleton } from '@sspart/ui/loading';

import { SspartTextField } from '@sspart/ui/inputs';
import { SspartListRow } from '@sspart/ui/list-row';
// Mirrors REPO_LIST_CAP on the server.
const LIST_CAP = 200;

interface Props {
    credentialId: string;
    projectId: string;
    selectedUrl: string;
    onPick: (repo: IRepoListing) => void;
    onPaste: () => void;
}

/** Search box + the credential's repos grouped by owner; picking one fills the dialog's URL. */
export function RepoPicker({ credentialId, projectId, selectedUrl, onPick, onPaste }: Props) {
    const [text, setText] = useState('');
    const [q, setQ] = useState('');
    useEffect(() => {
        const t = setTimeout(() => setQ(text.trim()), 300);
        return () => clearTimeout(t);
    }, [text]);
    // With GitHub connected, the person can browse their own repos too; the
    // dialog's credential still verifies and links whichever they pick.
    const githubConnected = useGithubConnected();
    const [source, setSource] = useState<'credential' | 'mine'>('credential');
    const mine = githubConnected && source === 'mine';
    const credentialList = useCredentialRepos(credentialId, projectId, q, !mine);
    const myList = useMyGithubRepos(q, mine);
    const list = mine ? myList : credentialList;
    const repos = list.data?.repos ?? [];
    const groups = useMemo(() => {
        const byOwner = new Map<string, IRepoListing[]>();
        for (const r of repos) byOwner.set(r.owner, [...(byOwner.get(r.owner) ?? []), r]);
        return [...byOwner.entries()].sort(([a], [b]) => a.localeCompare(b));
    }, [repos]);
    const [opened, setOpened] = useState<Set<string>>(new Set());
    // A search, or a single owner, opens every group: the match is what the user is after.
    const isOpen = (owner: string) => q !== '' || groups.length === 1 || opened.has(owner);
    const toggle = (owner: string) =>
        setOpened((prev) => {
            const next = new Set(prev);
            if (next.has(owner)) next.delete(owner);
            else next.add(owner);
            return next;
        });

    if (list.data && !list.data.supported) {
        return (
            <Box
                sx={{
                    mb: 1.5
                }}>
                <SspartAlert
                    action={
                        <SspartButton tone='neutral' variant='ghost' size="small" onClick={onPaste}>
                            Paste URL
                        </SspartButton>
                    }>This credential's host has no repository list in Atlas. Paste the repository
                                                                    URL instead.
                                                                </SspartAlert>
            </Box>
        );
    }

    return (
        <Box sx={{ mb: 1.5 }}>
            {githubConnected && (
                <ToggleButtonGroup
                    exclusive
                    size="small"
                    value={source}
                    onChange={(_, v: 'credential' | 'mine' | null) => v && setSource(v)}
                    aria-label="Browse repositories from"
                    sx={{ mb: 0.5 }}
                >
                    <ToggleButton value="credential" sx={{ textTransform: 'none' }}>
                        This credential
                    </ToggleButton>
                    <ToggleButton value="mine" sx={{ textTransform: 'none' }}>
                        My GitHub
                    </ToggleButton>
                </ToggleButtonGroup>
            )}
            <Box sx={{ mb: 0.5 }}>
                <SspartTextField label="Search repositories" value={text} onChange={setText} />
            </Box>
            <Box
                sx={{
                    border: `1px solid ${COLOR.border.base}`,
                    borderRadius: '8px',
                    maxHeight: 280,
                    overflow: 'auto',
                }}
            >
                {list.isPending ? (
                    <Box sx={{ p: 1 }}>
                        {[0, 1, 2].map((i) => (
                            <SspartSkeleton key={i} height={28} />
                        ))}
                    </Box>
                ) : list.isError ? (
                    <Box
                        sx={{
                            m: 0.5
                        }}>
                        <SspartAlert tone="error">
                            {list.error instanceof Error
                                ? list.error.message
                                : 'Could not list repositories'}
                        </SspartAlert>
                    </Box>
                ) : groups.length === 0 ? (
                    <Typography sx={{ p: 1, fontSize: 13, color: COLOR.text.secondary }}>
                        {q
                            ? 'No repositories match.'
                            : mine
                              ? 'Your GitHub account sees no repositories.'
                              : 'This credential sees no repositories.'}
                    </Typography>
                ) : (
                    <Box component="ul" aria-label="Repositories" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                        {groups.map(([owner, items]) => (
                            <li key={owner}>
                                <Box
                                    component="button"
                                    type="button"
                                    onClick={() => toggle(owner)}
                                    aria-expanded={isOpen(owner)}
                                    sx={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 0.5,
                                        width: '100%',
                                        px: 1,
                                        py: 0.75,
                                        border: 0,
                                        bgcolor: 'transparent',
                                        color: 'inherit',
                                        font: 'inherit',
                                        fontSize: 13,
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                        '&:hover': { bgcolor: COLOR.neutral.bg },
                                    }}
                                >
                                    <SspartIcon name={isOpen(owner) ? 'down' : 'chev'} size={20} />
                                    {owner}
                                    <Box component="span" sx={{ color: COLOR.text.secondary, fontWeight: 400 }}>
                                        {items.length}
                                    </Box>
                                </Box>
                                {isOpen(owner) && (
                                    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, pl: 2 }}>
                                        {items.map((r) => (
                                            <li key={r.full_name}>
                                                <SspartListRow
                                                    density="compact"
                                                    title={r.name}
                                                    subtitle={[r.default_branch, r.private ? 'private' : null]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                    selected={r.clone_url === selectedUrl}
                                                    onClick={() => onPick(r)}
                                                />
                                            </li>
                                        ))}
                                    </Box>
                                )}
                            </li>
                        ))}
                    </Box>
                )}
            </Box>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, mt: 0.5 }}>
                <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                    {repos.length >= LIST_CAP
                        ? `Showing the first ${LIST_CAP}. Search to narrow the list.`
                        : ''}
                </Typography>
                <Link
                    component="button"
                    type="button"
                    onClick={onPaste}
                    sx={{ fontSize: 12, whiteSpace: 'nowrap' }}
                >
                    Paste URL instead
                </Link>
            </Box>
        </Box>
    );
}
