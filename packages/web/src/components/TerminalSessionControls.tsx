// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import type { ICliSession } from '@atlas/shared';
import {
    usePauseCliSession,
    useResumeCliSession,
    useStopCliSession,
} from '../hooks/useCliSessions.js';
import { useToast } from '../hooks/useToast.js';
import { useProjectRepos } from '../hooks/useProjectRepos.js';
import { StopSessionModal, type StopSessionResult } from './StopSessionModal.js';
import { ConfirmActionModal } from './ConfirmActionModal.js';

import { SspartButton } from '@sspart/ui/button';

// The old copy said "Session stopped + branch pushed" unconditionally, which
// was already wrong when nothing got pushed — and is now also wrong when the
// Owner opts out of the PR. Report what actually happened.
function stopToast(r: StopSessionResult): { message: string; detail?: string } {
    if (r.prUrl) return { message: 'Session stopped + PR opened', detail: r.prUrl };
    if (r.pushed) return { message: 'Session stopped + branch pushed' };
    return { message: 'Session stopped' };
}

interface StopControlProps {
    open: boolean;
    session: ICliSession;
    onClose: () => void;
    onClosed: (result: StopSessionResult) => void;
}

/**
 * Picks the right Stop affordance for the session's kind.
 *
 * `StopSessionModal` is a review-and-finalize gate: it diffs the worktree,
 * offers per-file staging, and ends in commit + push + PR. None of that
 * exists for a standalone session — the server closes it with no git work at
 * all — so showing that modal would offer buttons that do nothing and diff a
 * folder Atlas has no claim on. A plain confirm is the honest surface.
 */
function StopControlModal({ open, session, onClose, onClosed }: StopControlProps) {
    const stop = useStopCliSession();
    const toast = useToast();
    const { data: repos } = useProjectRepos(session.project_id ?? '');

    if (session.project_id !== null) {
        return (
            <StopSessionModal
                open={open}
                sessionId={session.id}
                onClose={onClose}
                onClosed={onClosed}
                pushOnly={repos?.find((r) => r.id === session.repo_id)?.provider === 'generic'}
            />
        );
    }

    return (
        <ConfirmActionModal
            open={open}
            title="Close terminal?"
            body={`The CLI process ends and the session moves to closed.\n\n${
                session.worktree_path ?? 'The folder'
            } is left exactly as it is — nothing is committed, pushed, or deleted.`}
            confirmLabel="Close terminal"
            tone="destructive"
            busy={stop.isPending}
            onCancel={onClose}
            onConfirm={() =>
                stop.mutate(
                    { id: session.id, input: { files_to_stage: [], open_pull_request: false } },
                    {
                        onSuccess: () => onClosed({ pushed: false, committed: false, prUrl: null }),
                        onError: (err: Error) =>
                            toast.show({ message: 'Could not close', detail: err.message }),
                    }
                )
            }
        />
    );
}

/**
 * The Stop dialog, owned outside any menu: a closing menu would unmount the
 * dialog with it.
 */
export function useTerminalStopModal(
    session: ICliSession,
    onStopped?: () => void
): { stopRequest: () => void; stopModalElement: ReactElement } {
    const [open, setOpen] = useState(false);
    const toast = useToast();
    const stopModalElement = (
        <StopControlModal
            open={open}
            session={session}
            onClose={() => setOpen(false)}
            onClosed={(result) => {
                setOpen(false);
                toast.show(stopToast(result));
                onStopped?.();
            }}
        />
    );
    return { stopRequest: () => setOpen(true), stopModalElement };
}

/** What can be done to this session now; PaneChrome lists them in its menu. */
export function useSessionActions(session: ICliSession, onStop: () => void) {
    const toast = useToast();
    const pause = usePauseCliSession();
    const resume = useResumeCliSession();
    const { status } = session;
    return [
        status === 'active' && {
            label: pause.isPending ? 'Pausing…' : 'Pause',
            icon: 'pause' as const,
            disabled: pause.isPending,
            onClick: () =>
                pause.mutate(session.id, {
                    onSuccess: () => toast.show({ message: 'Session paused' }),
                    onError: (err: Error) =>
                        toast.show({ message: 'Could not pause', detail: err.message }),
                }),
        },
        status === 'paused' && {
            label: resume.isPending ? 'Resuming…' : 'Resume',
            icon: 'play' as const,
            disabled: resume.isPending,
            onClick: () =>
                resume.mutate(session.id, {
                    onSuccess: () => toast.show({ message: 'Session resumed' }),
                    onError: (err: Error) =>
                        toast.show({ message: 'Could not resume', detail: err.message }),
                }),
        },
        (status === 'active' || status === 'paused') && {
            label: 'Stop',
            icon: 'stop' as const,
            tone: 'error' as const,
            onClick: onStop,
        },
    ].filter((a) => a !== false);
}

export function TerminalSessionControls({
    session,
    onStopped,
}: {
    session: ICliSession;
    onStopped?: (() => void) | undefined;
}) {
    const { stopRequest, stopModalElement } = useTerminalStopModal(session, onStopped);
    const actions = useSessionActions(session, stopRequest);
    return (
        <>
            <Box sx={{ display: 'flex', gap: 0.5 }}>
                {actions.map(({ label, ...a }) => (
                    <SspartButton
                        key={a.icon}
                        size="small"
                        {...(a.icon !== 'play' && {
                            tone: a.icon === 'stop' ? 'error' : 'neutral',
                            variant: 'outline',
                        })}
                        {...a}
                    >
                        {label}
                    </SspartButton>
                ))}
            </Box>
            {stopModalElement}
        </>
    );
}
