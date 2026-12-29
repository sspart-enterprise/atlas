// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { IProject } from '@atlas/shared';
import { api } from '../../api/api.js';
import { useProjectRepos } from '../../hooks/useProjectRepos.js';
import { useToast } from '../../hooks/useToast.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartSelect } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

// Theme 09b — confirms the AI-Readiness Agent trigger. The Owner
// is already on the Project Detail page so we don't re-state the
// project; the dialog summarizes WHAT will happen (branch + files
// + push + PR) and that nothing on `main` is touched. On confirm,
// starts the AI Readiness workflow and opens its run view so the
// Owner watches the work stream.
//
// ADR 0018 — the scaffold reads one checkout, and a project has 0..N equal
// repos, so the dialog names the repo it will analyse and lets the Owner pick
// when more than one is ready.

interface Props {
    project: IProject;
    open: boolean;
    onClose: () => void;
}

export function GenerateAiScaffoldDialog({ project, open, onClose }: Props) {
    const navigate = useNavigate();
    const toast = useToast();
    const [pending, setPending] = useState(false);
    const { data: repos = [] } = useProjectRepos(project.id);

    const readyRepos = useMemo(() => repos.filter((r) => r.clone_status === 'ready'), [repos]);
    const [repoId, setRepoId] = useState('');
    // Default to the first ready repo as soon as the list lands, and drop a
    // selection that a removed repo left behind.
    useEffect(() => {
        if (!readyRepos.some((r) => r.id === repoId)) setRepoId(readyRepos[0]?.id ?? '');
    }, [readyRepos, repoId]);

    const selected = readyRepos.find((r) => r.id === repoId) ?? null;

    async function handleGenerate(): Promise<void> {
        setPending(true);
        try {
            const { run_id, workflow_id } = await api.projects.generateAiScaffold(
                project.id,
                selected?.id
            );
            onClose();
            navigate(`/workflows/${workflow_id}/runs/${run_id}`);
        } catch (err) {
            toast.show({
                message: 'Generate AI scaffold failed',
                detail: (err as Error).message,
            });
        } finally {
            setPending(false);
        }
    }

    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            title='Generate AI scaffold'
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose} disabled={pending}>
                    Cancel
                </SspartButton>
                <SspartButton onClick={handleGenerate} disabled={pending || !selected}>
                    {pending ? 'Starting…' : 'Generate'}
                </SspartButton>
            </>}>
            {readyRepos.length > 1 && (
                <Box
                    sx={{
                        mt: 0.5,
                        mb: 1.5
                    }}>
                    <SspartSelect
                        label="Repo"
                        value={repoId}
                        onChange={setRepoId}
                        options={readyRepos.map((repo) => (
                            ({
                                value: repo.id,
                                label: repo.name
                            })
                        ))} />
                </Box>
            )}
            <SspartText sx={{
                mb: 1
            }}>
                {selected ? (
                    <>
                        Atlas will analyze <code>{selected.name}</code> at{' '}
                        <code>{selected.git_path}</code>, detect its stack, and generate{' '}
                        <code>AGENTS.md</code> + <code>CLAUDE.md</code> +{' '}
                        <code>.github/copilot-instructions.md</code> + <code>.agents/</code>{' '}
                        skeleton on a new <code>{project.branch_prefix}/wf/…</code> branch (the run's own), push it, and
                        open a PR for your review.
                    </>
                ) : (
                    <>This project has no repo ready to analyze.</>
                )}
            </SspartText>
            <SspartText>Files that already exist on{' '}<code>main</code>{' '}will be skipped. The agent never overwrites existing files and never force-pushes.</SspartText>
        </SspartDialog>
    );
}
