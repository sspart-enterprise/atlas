// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import type { CliSessionStatus } from '@atlas/shared';
import { api } from '../api/api.js';
import { useCliSession, useCliSessionTranscript } from '../hooks/useCliSessions.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { RunEventViewer, RUN_EVENT_SOURCE } from '../components/RunEventViewer.js';
import { AiUsagePanel } from '../components/AiUsagePanel.js';
import { COLOR } from '../theme/colors.js';
import { Breadcrumb } from '../components/Breadcrumb.js';
import { PAGE_TITLE_SX } from '../components/PageHeader.js';
import { formatAbsolute } from '../utils/time.js';
import { safeHref } from '../utils/safeHref.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartAlert, SspartSpinner } from '@sspart/ui/feedback';
import { SspartBadge } from '@sspart/ui/data';
import { SspartText, SspartStack } from '@sspart/ui/layout';

import { TextLink } from '../components/RouterLink.js';

const STATUS_COLOUR: Record<CliSessionStatus, 'success' | 'warning' | 'neutral' | 'error'> = {
    active: 'success',
    paused: 'warning',
    closed: 'neutral',
    errored: 'error',
};

export function TerminalHistory() {
    useSetPageTitle('Terminal History');
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();

    const { data: session, isLoading: sessionLoading, isError: sessionError } = useCliSession(id);
    const isTerminalState = session?.status === 'closed' || session?.status === 'errored';
    const transcriptQuery = useCliSessionTranscript(id, session?.status);

    // History pages only make sense for closed/errored sessions. If the user
    // deep-links to a live session's history (or pastes an old URL after the
    // session resumed), shunt them back to the live view. Deps narrowed to
    // session?.status so a TanStack refetch (which produces a fresh session
    // object reference on every poll) does not re-fire navigate(replace) and
    // hammer history.replaceState.
    useEffect(() => {
        if (id && session && (session.status === 'active' || session.status === 'paused')) {
            navigate(`/terminal/${id}`, { replace: true });
        }
    }, [id, session?.status, navigate]);

    if (!id) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
                <SspartAlert tone="error">Missing session id.</SspartAlert>
            </Box>
        );
    }

    if (sessionLoading) {
        return (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
                <SspartSpinner size='large' inline />
            </Box>
        );
    }

    if (sessionError || !session) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
                <SspartAlert tone="error">Session not found.{' '}<RouterLink to="/terminal">Back to sessions.</RouterLink>
                </SspartAlert>
            </Box>
        );
    }

    if (!isTerminalState) {
        // Effect above is already redirecting; render nothing while it fires.
        return null;
    }

    return (
        <Box
            sx={{
                px: { xs: 1.5, md: 4 },
                py: 2,
                display: 'flex',
                flexDirection: 'column',
                gap: 1.5,
                minHeight: '100%',
            }}
        >
            <Box>
                <Breadcrumb
                    items={[{ label: 'Terminal', href: '/terminal' }, { label: session.title }]}
                />
                <SspartStack
                    direction="row"
                    spacing={0.75}
                    sx={{
                        alignItems: 'center',
                    }}
                >
                    <SspartIcon
                        name='history'
                        size={24}
                        style={{
                            color: COLOR.text.secondary
                        }} />
                    <SspartText
                        variant='h3'
                        truncate
                        as='h1'
                        sx={{
                            ...PAGE_TITLE_SX,
                            flex: 1,
                            minWidth: 0
                        }}>
                        {session.title}
                    </SspartText>
                    <SspartBadge variant='outline'>{session.cli}</SspartBadge>
                    <SspartBadge tone={STATUS_COLOUR[session.status]}>{session.status}</SspartBadge>
                    {transcriptQuery.data?.jsonl_content ? (
                        <TextLink
                            href={api.cli.sessions.transcriptDownloadUrl(id)}
                            download
                            sx={{ fontSize: 12 }}
                        >
                            Download
                        </TextLink>
                    ) : null}
                </SspartStack>
            </Box>

            <Box
                sx={{
                    px: 1,
                    py: 0.75,
                    borderRadius: 1,
                    background: COLOR.bg.elevated,
                    border: `1px solid ${COLOR.border.base}`,
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 2,
                }}
            >
                <MetaField label="Branch" value={session.worktree_branch ?? '—'} />
                <MetaField label="Model" value={session.model} />
                <MetaField label="Closed at" value={formatAbsolute(session.closed_at)} mono />
                {transcriptQuery.data?.ingested_at ? (
                    <MetaField
                        label="Transcript captured"
                        value={formatAbsolute(transcriptQuery.data.ingested_at)}
                        mono
                    />
                ) : null}
            </Box>

            {session.finalize_pr_url && /^https:\/\//i.test(session.finalize_pr_url) ? (
                <SspartAlert tone="success">Session closed. PR:{' '}
                    <a
                        href={safeHref(session.finalize_pr_url)}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        {session.finalize_pr_url}
                    </a>
                </SspartAlert>
            ) : session.finalize_pr_url ? (
                <SspartAlert tone="warning">Session closed. PR link rejected (must be https):{' '}{session.finalize_pr_url}
                </SspartAlert>
            ) : null}

            {transcriptQuery.isLoading ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
                    <SspartSpinner size='large' inline />
                </Box>
            ) : transcriptQuery.isError ? (
                <SspartAlert tone="error">Could not load transcript:{' '}
                    {(transcriptQuery.error as Error)?.message ?? 'unknown error'}
                </SspartAlert>
            ) : !transcriptQuery.data?.jsonl_content ? (
                <SspartAlert>Transcript unavailable — the CLI may have removed its on-disk copy, or the
                                        session ended before any output was written. The session row is still preserved.
                                    </SspartAlert>
            ) : (
                // Reuses the same master-detail viewer the agent-run detail
                // page uses. Source maps the CLI to the viewer's per-format
                // preview extractor: claude PTY-mode session JSONL vs
                // copilot's events.jsonl, codex's rollout (gemini and opencode sessions
                // store no transcript). Selection resets when the session
                // id changes.
                <RunEventViewer
                    content={transcriptQuery.data.jsonl_content}
                    source={RUN_EVENT_SOURCE[transcriptQuery.data.source].pty}
                    resetKey={id}
                />
            )}

            {/* Token + USD cost card. Mirrors the AgentRunDetail panel —
                both pages render the same component. Populated at session
                close by parsing per-event usage from the ingested PTY
                JSONL (see api `pty-transcript-usage.ts`). Hidden only when
                cost, input and output tokens are all null; a session with tokens but no
                priced cost (copilot, unpriced claude model, codex) shows
                the panel with Cost "—". */}
            <AiUsagePanel
                total_cost_usd={session.total_cost_usd}
                input_tokens={session.input_tokens}
                output_tokens={session.output_tokens}
                cache_creation_tokens={session.cache_creation_tokens}
                cache_read_tokens={session.cache_read_tokens}
            />
        </Box>
    );
}

function MetaField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
    return (
        <SspartStack spacing={0}>
            <SspartText
                variant='caption2'
                tone='secondary'
            >
                {label}
            </SspartText>
            <SspartText variant='caption' weight={500} mono={!!mono} as='p'>
                {value}
            </SspartText>
        </SspartStack>
    );
}
