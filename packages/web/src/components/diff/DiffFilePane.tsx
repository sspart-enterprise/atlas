// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import type { CliSessionDiffFile, CliSessionDiffScopeName } from '@atlas/shared';
import { useCliSessionFilePatch } from '../../hooks/useCliSessions.js';
import { useWorkflowRunFilePatch } from '../../hooks/useWorkflows.js';
import { COLOR } from '../../theme/colors.js';
import { parseUnifiedDiff } from './parseUnifiedDiff.js';
import { buildSplitRows, buildUnifiedRows } from './diffRows.js';
import { SplitDiffView, UnifiedDiffView, MAX_ROWS_PER_FILE } from './DiffViews.js';
import type { DiffViewMode } from './diffViewPrefs.js';
import { SspartButton, SspartIconButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartSkeleton } from '@sspart/ui/loading';
import { SspartText, SspartStack } from '@sspart/ui/layout';

// 2026-08-04 — Terminal finalize diff, right pane. Owns the per-file patch
// query and every pane-level state (loading / error / binary / too-large /
// nothing-selected).

/**
 * Above this the pane makes you ask before downloading. Arrow-keying through
 * a file list shouldn't silently pull a multi-megabyte patch per keystroke.
 */
const LARGE_DIFF_LINES = 5_000;

/** Context ladder for the expand affordance. 25 is the server's max. */
const CONTEXT_STEPS = [3, 25] as const;

interface Props {
    sessionId: string;
    scope: CliSessionDiffScopeName;
    file: CliSessionDiffFile | null;
    viewMode: DiffViewMode;
    wrap: boolean;
    /** Mobile master/detail — shows a back button when provided. */
    onBack?: (() => void) | undefined;
    /**
     * Read the patch from a workflow run's repo instead of a terminal session
     * (the run page's Changes section); `sessionId` is then ignored.
     */
    runRepo?: { runId: string; repoId: string } | undefined;
}

export function DiffFilePane({ sessionId, scope, file, viewMode, wrap, onBack, runRepo }: Props) {
    const [contextStep, setContextStep] = useState(0);
    const [largeConfirmed, setLargeConfirmed] = useState<string | null>(null);

    const isLarge =
        file !== null && !file.binary && file.additions + file.deletions > LARGE_DIFF_LINES;
    const gated = isLarge && largeConfirmed !== file?.path;
    const fetchable = file !== null && !file.binary && !file.too_large && !gated;

    // contextStep only ever steps up to the last index, so the fallback never applies.
    /* v8 ignore next */
    const context = CONTEXT_STEPS[contextStep] ?? CONTEXT_STEPS[0];
    // Both hooks always run (rules of hooks); only the one for this pane's
    // source is enabled, so only one request is ever made.
    const sessionQuery = useCliSessionFilePatch(
        sessionId,
        scope,
        file?.path ?? null,
        context,
        fetchable && !runRepo
    );
    const runQuery = useWorkflowRunFilePatch(
        runRepo?.runId ?? '',
        runRepo?.repoId ?? '',
        scope,
        file?.path ?? null,
        context,
        fetchable && Boolean(runRepo)
    );
    const query = runRepo ? runQuery : sessionQuery;

    const parsed = useMemo(() => {
        const text = query.data?.patch;
        if (!text) return null;
        return parseUnifiedDiff(text);
    }, [query.data?.patch]);

    const rows = useMemo(() => {
        const first = parsed?.files[0];
        if (!first) return null;
        return viewMode === 'split' ? buildSplitRows(first) : buildUnifiedRows(first);
    }, [parsed, viewMode]);

    const header = (
        <SspartStack
            direction="row"
            spacing={0.5}
            sx={{
                alignItems: 'center',
                px: 0.75,
                py: 0.375,
                borderBottom: `1px solid ${COLOR.border.base}`,
                flexShrink: 0,
                minHeight: 36,
            }}
        >
            {onBack && (
                <SspartIconButton icon='arrow-left' label="Back to file list" size="small" onClick={onBack} />
            )}
            <SspartText variant='caption2' mono truncate>
                {file ? (file.old_path ? `${file.old_path} → ${file.path}` : file.path) : ''}
            </SspartText>
        </SspartStack>
    );

    if (!file) {
        return (
            <SspartStack
                sx={{
                    alignItems: 'center',
                    justifyContent: 'center',
                    height: '100%',
                    p: 2,
                }}
            >
                <SspartText variant='caption' tone='secondary' as='p'>
                    Select a file to see its changes.
                </SspartText>
            </SspartStack>
        );
    }

    let body: React.ReactNode;
    if (file.binary) {
        body = (
            <Box sx={{ p: 1 }}>
                <SspartAlert>Binary file — no text diff to show.</SspartAlert>
            </Box>
        );
    } else if (file.too_large) {
        body = (
            <Box sx={{ p: 1 }}>
                <SspartAlert tone="warning">File is too large to diff. Review it in your editor.
                                    </SspartAlert>
            </Box>
        );
    } else if (gated) {
        body = (
            <SspartStack
                spacing={0.75}
                sx={{
                    alignItems: 'center',
                    justifyContent: 'center',
                    height: '100%',
                    p: 2,
                }}
            >
                <SspartText variant='caption' tone='secondary' as='p'>
                    Large diff — {file.additions + file.deletions} changed lines.
                </SspartText>
                <SspartButton
                    tone='neutral'
                    variant='outline'
                    size="small"
                    onClick={() => setLargeConfirmed(file.path)}
                >
                    Show anyway
                </SspartButton>
            </SspartStack>
        );
    } else if (query.isPending) {
        body = (
            <Box sx={{ p: 0.75 }}>
                <Box
                    sx={{
                        mb: 0.25
                    }}>
                    <SspartSkeleton variant='rect' height={16} />
                </Box>
                <Box
                    sx={{
                        mb: 0.25
                    }}>
                    <SspartSkeleton variant='rect' height={16} />
                </Box>
                <SspartSkeleton variant='rect' width="70%" height={16} />
            </Box>
        );
    } else if (query.isError) {
        body = (
            <Box sx={{ p: 1 }}>
                <SspartAlert tone="error">Could not load this diff.{' '}{(query.error as Error)?.message ?? ''}
                </SspartAlert>
            </Box>
        );
    } else if (query.data?.truncated) {
        body = (
            <Box sx={{ p: 1 }}>
                <SspartAlert tone="warning">Diff truncated by the server ({query.data.byte_size}{' '}bytes).</SspartAlert>
            </Box>
        );
    } else if (!rows || rows.length === 0) {
        body = (
            <Box sx={{ p: 1 }}>
                <SspartText variant='caption' tone='secondary' as='p'>
                    No textual changes (mode or rename only).
                </SspartText>
            </Box>
        );
    } else if (rows.length > MAX_ROWS_PER_FILE) {
        body = (
            <Box sx={{ p: 1 }}>
                <SspartAlert tone="warning">Diff truncated at{' '}{MAX_ROWS_PER_FILE.toLocaleString()}{' '}lines.</SspartAlert>
            </Box>
        );
    } else {
        const canExpand = contextStep < CONTEXT_STEPS.length - 1;
        const onExpand = canExpand ? () => setContextStep((s) => s + 1) : undefined;
        body =
            viewMode === 'split' ? (
                <SplitDiffView
                    rows={rows as never}
                    path={file.path}
                    wrap={wrap}
                    onExpandContext={onExpand}
                    canExpand={canExpand}
                />
            ) : (
                <UnifiedDiffView
                    rows={rows as never}
                    path={file.path}
                    wrap={wrap}
                    onExpandContext={onExpand}
                    canExpand={canExpand}
                />
            );
    }

    return (
        <SspartStack sx={{ height: '100%', minHeight: 0 }}>
            {header}
            <Box sx={{ flex: 1, minHeight: 0 }}>{body}</Box>
        </SspartStack>
    );
}
