// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import Box from '@mui/material/Box';
import type { CliSessionDiffScopeName, WorkflowRunRepoDiff } from '@atlas/shared';
import { useWorkflowRunDiff } from '../../hooks/useWorkflows.js';
import { StopSessionReviewPanel } from '../../components/StopSessionReviewPanel.js';
import { loadDiffPrefs, saveDiffPrefs, type DiffPrefs } from '../../components/diff/diffViewPrefs.js';
import { COLOR } from '../../theme/colors.js';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartSkeleton } from '@sspart/ui/loading';

import { SspartTabs, SspartText, SspartStack } from '@sspart/ui/layout';

// The run's code changes, reviewed here instead of on GitHub. The two-pane
// body is the terminal Stop modal's panel in read-only mode; this section only
// adds the repo picker and the states that are specific to a run: which copy
// of the work was read (live worktree, or the pushed branch after delivery
// removed it), and an honest "unavailable" once the branch is gone.

const NO_SELECTION: Record<string, boolean> = {};
const noop = () => undefined;

function RepoBody({ runId, repo }: { runId: string; repo: WorkflowRunRepoDiff }) {
    const [scope, setScope] = useState<CliSessionDiffScopeName>('committed');
    const [prefs, setPrefs] = useState<DiffPrefs>(loadDiffPrefs);
    const update = (patch: Partial<DiffPrefs>) => {
        const next = { ...prefs, ...patch };
        setPrefs(next);
        saveDiffPrefs(next);
    };

    if (!repo.summary) {
        return (
            <Box sx={{ p: 1 }}>
                <SspartAlert>{repo.reason}</SspartAlert>
            </Box>
        );
    }
    return (
        <>
            <SspartText
                variant='caption2'
                tone='secondary'
                sx={{
                    display: 'block',
                    px: 1,
                    pt: 0.75
                }}>
                {repo.source === 'branch'
                    ? "Read from the run's branch — its checkout was removed after delivery."
                    : "Read from the run's checkout."}
                {repo.summary.base_ref ? ` Compared with ${repo.summary.base_ref}.` : ''}
            </SspartText>
            <Box sx={{ height: { xs: 520, md: 640 }, display: 'flex' }}>
                <StopSessionReviewPanel
                    sessionId=""
                    runRepo={{ runId, repoId: repo.repo_id }}
                    summary={repo.summary}
                    isLoading={false}
                    error={null}
                    scope={scope}
                    onScopeChange={setScope}
                    selected={NO_SELECTION}
                    onToggle={noop}
                    onToggleAll={noop}
                    viewMode={prefs.viewMode}
                    onViewModeChange={(viewMode) => update({ viewMode })}
                    wrap={prefs.wrap}
                    onWrapChange={(wrap) => update({ wrap })}
                />
            </Box>
        </>
    );
}

export function RunChangesSection({ runId }: { runId: string }) {
    const ref = useRef<HTMLElement>(null);
    const { hash } = useLocation();
    // The diff costs several git processes per repo, and the section sits
    // below a tall canvas most visits never scroll past. Fetch it once the
    // section is near the viewport (or linked to directly), not on every view.
    const [near, setNear] = useState(hash === '#changes' || typeof IntersectionObserver === 'undefined');
    useEffect(() => {
        if (near || !ref.current) return;
        const io = new IntersectionObserver(
            (entries) => {
                if (entries.some((e) => e.isIntersecting)) setNear(true);
            },
            { rootMargin: '200px' },
        );
        io.observe(ref.current);
        return () => io.disconnect();
    }, [near]);
    const { data, isLoading, error } = useWorkflowRunDiff(runId, near);
    const [repoId, setRepoId] = useState<string | null>(null);

    // The Task page links here as `#changes`; the router does not scroll to
    // hashes, and this section renders after the run loads.
    useEffect(() => {
        if (hash === '#changes') ref.current?.scrollIntoView?.({ block: 'start' });
    }, [hash]);

    const repos = data?.repos ?? [];
    const active = repos.find((r) => r.repo_id === repoId) ?? repos[0] ?? null;

    let body: React.ReactNode;
    if (!near || isLoading) {
        body = (
            <SspartStack spacing={0.5} sx={{ p: 1 }}>
                <SspartSkeleton variant='rect' height={24} />
                <SspartSkeleton variant='rect' height={200} />
            </SspartStack>
        );
    } else if (error) {
        body = (
            <Box sx={{ p: 1 }}>
                <SspartAlert tone="error">Could not load the changes.{' '}{error.message}</SspartAlert>
            </Box>
        );
    } else if (!active) {
        body = (
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    p: 1
                }}>
                This run has no repository checkout, so there are no code changes to review.
            </SspartText>
        );
    } else {
        body = (
            <>
                {repos.length > 1 && (
                    <Box
                        sx={{
                            px: 0.75
                        }}>
                        <SspartTabs
                            label='Repository'
                            value={active.repo_id}
                            onChange={setRepoId}
                            tabs={repos.map(r => ({
                                value: r.repo_id,
                                label: r.repo_name
                            }))} />
                    </Box>
                )}
                {/* Keyed so scope and file selection reset per repo. */}
                <RepoBody key={active.repo_id} runId={runId} repo={active} />
            </>
        );
    }

    return (
        <Box
            component="section"
            id="changes"
            ref={ref}
            aria-label="Changes"
            sx={{
                mt: 1.5,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                background: COLOR.bg.elevated,
                overflow: 'hidden',
            }}
        >
            <SspartText
                variant='caption'
                tone='secondary'
                sx={{
                    display: 'block',
                    px: 1,
                    pt: 0.75
                }}>
                Changes
            </SspartText>
            {body}
        </Box>
    );
}
