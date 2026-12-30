// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import { RUNNER_PROBED_TOOLS, type IRunnerCapabilities } from '@atlas/shared';
import { AtlasApiError } from '../api/api.js';
import type { CliFixCommands, RunnerDetail as IRunnerDetailView } from '../api/runner-env.js';
import { Breadcrumb } from '../components/Breadcrumb.js';
import { CloneStatusChip } from '../components/CloneStatusChip.js';
import { PAGE_TITLE_SX } from '../components/PageHeader.js';
import { PageTitleIcon } from '../components/PageTitleIcon.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useProbeRunner, useRunner, useUpdateOwnRunnerLabels } from '../hooks/useRunnerDetail.js';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { itemPath } from '../utils/itemPath.js';
import { RUNNER_LABELS_HELP, RUNNER_LABELS_RULE, formatRunnerLabels, parseRunnerLabels, runnerLabelsValid } from '../utils/runnerLabels.js';
import { WorkflowRunStatusChip } from './workflows/WorkflowRunStatusChip.js';
import { NotFound } from './NotFound.js';
import { RouterLink } from '../components/RouterLink.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert, SspartSpinner } from '@sspart/ui/feedback';
import { SspartBadge } from '@sspart/ui/data';
import { SspartTextField } from '@sspart/ui/inputs';

import { SspartSimpleTable } from '@sspart/ui/simple-table';
import { SspartText, SspartStack, SspartCard } from '@sspart/ui/layout';

const RECHECK_TIMEOUT_MS = 60_000;
const MONO = { fontFamily: font.mono, fontSize: 12 } as const;
const MUTED = { fontSize: 13, color: COLOR.text.secondary } as const;

const CLIS: Array<{ id: keyof CliFixCommands; label: string }> = [
    { id: 'claude', label: 'Claude Code' },
    { id: 'codex', label: 'Codex' },
    { id: 'copilot', label: 'Copilot' },
    { id: 'gemini', label: 'Gemini' },
    { id: 'opencode', label: 'OpenCode' },
    { id: 'gh', label: 'GitHub CLI' },
    { id: 'glab', label: 'GitLab CLI' },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <SspartCard
            as="section"
            sx={{
                mb: 1.5
            }}>
            <SspartText
                variant='h6'
                as='h2'
                sx={{
                    mb: 0.75
                }}>
                {title}
            </SspartText>
            {children}
        </SspartCard>
    );
}

interface Fact {
    label: string;
    value: ReactNode;
}

function Facts({ title, head, items }: { title: string; head: string; items: Fact[] }) {
    return (
        <SspartSimpleTable
            label={title}
            rows={items}
            getRowId={(i) => i.label}
            columns={[
                { field: 'label', header: head, width: 180 },
                { field: 'value', header: title === 'Toolchains' ? 'Version' : 'Value', render: (i) => i.value },
            ]}
        />
    );
}

function LoginCell({ caps, cli, commands }: { caps: IRunnerCapabilities; cli: keyof CliFixCommands; commands: CliFixCommands }) {
    if (!caps[cli]) return <>—</>;
    const state = caps.logged_in[cli];
    if (state === true) return <>Logged in</>;
    if (state === false) {
        return (
            <>
                Not logged in. On this machine run <Box component="code" sx={MONO}>{commands[cli].login}</Box>
            </>
        );
    }
    return <Box component="span" sx={{ color: COLOR.text.secondary }}>Login not checked</Box>;
}

function LabelsEditor({ r, onDone }: { r: IRunnerDetailView; onDone: () => void }) {
    const update = useUpdateOwnRunnerLabels(r.id);
    const [text, setText] = useState(formatRunnerLabels(r.labels));
    const labels = parseRunnerLabels(text);
    const bad = !runnerLabelsValid(labels);
    return (
        <SspartStack spacing={0.75} sx={{ maxWidth: 420 }}>
            {update.error && <SspartAlert tone="error">{update.error.message}</SspartAlert>}
            <SspartTextField
                label="Labels"
                autoFocus
                value={text}
                error={bad ? RUNNER_LABELS_RULE : null}
                hint={RUNNER_LABELS_HELP}
                onChange={setText} />
            <SspartStack direction="row" spacing={0.5}>
                <SspartButton
                    size="small"
                    disabled={bad || update.isPending}
                    onClick={() => update.mutate(labels, { onSuccess: onDone })}>
                    Save
                </SspartButton>
                <SspartButton tone='neutral' variant='ghost' size="small" onClick={onDone}>
                    Cancel
                </SspartButton>
            </SspartStack>
        </SspartStack>
    );
}

/** `/runners/:id`: what one runner has (CLIs, toolchains, env keys), its clones and recent runs. */
export function RunnerDetail() {
    const { id = '' } = useParams();
    const me = useCurrentUser();
    // The probed_at the runner had when Re-check was pressed: "Checking…" until it changes.
    const [checkingFrom, setCheckingFrom] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [timedOut, setTimedOut] = useState(false);
    const { data: r, error, isLoading } = useRunner(id, checkingFrom !== null);
    const probe = useProbeRunner(id);
    useSetPageTitle(r?.name ?? 'Runner');

    const probedAt = r?.capabilities?.probed_at ?? '';
    const checking = checkingFrom !== null && probedAt === checkingFrom && r?.status === 'online';
    useEffect(() => {
        if (checkingFrom !== null && !checking && r) setCheckingFrom(null);
    }, [checkingFrom, checking, r]);
    // A runner that never answers (an older version, a hung probe) must not leave "Checking…" forever.
    useEffect(() => {
        if (!checking) return;
        const t = setTimeout(() => {
            setCheckingFrom(null);
            setTimedOut(true);
        }, RECHECK_TIMEOUT_MS);
        return () => clearTimeout(t);
    }, [checking]);

    if (error instanceof AtlasApiError && error.status === 404) return <NotFound />;
    if (isLoading || !r) {
        return (
            <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                {error ? <SspartAlert tone="error">{error.message}</SspartAlert> : <SspartSpinner inline />}
            </Box>
        );
    }

    const isOwner = !!me && r.user_id === me.id;
    const caps = r.capabilities;
    const online = r.status === 'online' && !r.revoked_at;
    const status = r.revoked_at ? 'Revoked' : online ? 'Online' : 'Offline';
    const extras = caps ? Object.keys(caps.tools).filter((t) => !(RUNNER_PROBED_TOOLS as readonly string[]).includes(t)) : [];
    const tools = [...RUNNER_PROBED_TOOLS, ...extras.sort()];

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <Breadcrumb items={[isOwner ? { label: 'My runners', href: '/runners' } : { label: 'All runners', href: '/admin/runners' }, { label: r.name }]} />
            <SspartStack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.75, mb: 2 }}>
                <SspartText variant='h3' as='h1' sx={{
                    ...PAGE_TITLE_SX,
                    mr: 'auto'
                }}>
                    <PageTitleIcon name="dns" />
                    {r.name}
                </SspartText>
                <SspartBadge tone={online ? 'success' : r.revoked_at ? 'error' : 'neutral'}>{status}</SspartBadge>
                {online && (
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        disabled={checking || probe.isPending}
                        onClick={() => {
                            setTimedOut(false);
                            probe.mutate(undefined, { onSuccess: () => setCheckingFrom(probedAt) });
                        }}>
                        {checking ? 'Checking…' : 'Re-check'}
                    </SspartButton>
                )}
                {isOwner && !r.revoked_at && !editing && (
                    <SspartButton tone='neutral' variant='outline' onClick={() => setEditing(true)}>
                        Edit labels
                    </SspartButton>
                )}
            </SspartStack>
            {timedOut && (
                <Box
                    sx={{
                        mb: 1.5
                    }}>
                    <SspartAlert tone="warning" onClose={() => setTimedOut(false)}>The runner did not answer within 60 seconds. Make sure it runs the latest atlas-runner, then press Re-check again.
                                        </SspartAlert>
                </Box>
            )}
            {probe.error && (
                <Box
                    sx={{
                        mb: 1.5
                    }}>
                    <SspartAlert tone="error">
                        {probe.error.message}
                    </SspartAlert>
                </Box>
            )}

            <Section title="Machine">
                <Facts
                    title="Machine"
                    head="Detail"
                    items={[
                        { label: 'OS', value: [r.os ?? '—', caps?.arch].filter(Boolean).join(' · ') },
                        { label: 'Hostname', value: r.hostname ?? '—' },
                        { label: 'Runner version', value: r.version ?? '—' },
                        { label: 'Workspace', value: <Box sx={{ overflowWrap: 'anywhere' }}>{r.workspace_path ?? '—'}</Box> },
                        { label: 'Tasks at once', value: r.max_parallel_jobs },
                        { label: 'Last seen', value: r.last_seen_at ? new Date(r.last_seen_at).toLocaleString() : 'Never' },
                        {
                            label: 'Last checked',
                            value: probedAt
                                ? new Date(probedAt).toLocaleString()
                                : 'Not reported: start this runner once with the new version',
                        },
                    ]}
                />
            </Section>

            <Section title="AI CLIs">
                {caps ? (
                    <SspartSimpleTable
                        label="AI CLIs"
                        rows={CLIS}
                        columns={[
                            { field: 'label', header: 'CLI' },
                            {
                                field: 'version',
                                header: 'Version',
                                mono: true,
                                render: (c) => (caps[c.id] ? (caps.versions[c.id] ?? 'Found') : 'Not found'),
                            },
                            {
                                field: 'login',
                                header: 'Login',
                                render: (c) => <LoginCell caps={caps} cli={c.id} commands={r.cli_commands} />,
                            },
                        ]}
                    />
                ) : (
                    <SspartText sx={MUTED}>Not connected yet.</SspartText>
                )}
            </Section>

            <Section title="Git identities">
                {caps && caps.git_identities.length > 0 ? (
                    <SspartStack direction="row" spacing={0.25} useFlexGap sx={{ flexWrap: 'wrap', mb: 0.5 }}>
                        {caps.git_identities.map((i) => (
                            <SspartBadge key={i.name} variant='outline'>{`${i.name} · ${i.type === 'app' ? 'bot' : 'GitHub login'}`}</SspartBadge>
                        ))}
                    </SspartStack>
                ) : (
                    <SspartText sx={MUTED}>None: jobs use this machine&apos;s own git and GitHub login.</SspartText>
                )}
                <SspartText variant='caption' as='p' sx={{ ...MUTED, mt: 0.5 }}>
                    Add one with <Box component="code" sx={MONO}>{`atlas-runner identity add --name ${r.name} --bot <folder>`}</Box> (or{' '}
                    <Box component="code" sx={MONO}>--gh &lt;login&gt;</Box>), then press Re-check. Keys stay on this machine.
                </SspartText>
            </Section>

            <Section title="Toolchains">
                <Facts
                    title="Toolchains"
                    head="Tool"
                    items={tools.map((t) => ({
                        label: t,
                        // Same test as dispatch: present when probed, even with an empty version line (review M4).
                        value: caps && Object.hasOwn(caps.tools, t) ? caps.tools[t] || 'Found' : 'Not found',
                    }))}
                />
                <SspartText
                    variant='caption'
                    as='p'
                    sx={{
                        ...MUTED,
                        mt: 0.5
                    }}>
                    Add more with <Box component="code" sx={MONO}>ATLAS_RUNNER_TOOLS=terraform,kubectl</Box> when you start the runner.
                </SspartText>
            </Section>

            <Section title="Environment file">
                {caps?.env_file && (
                    <SspartText sx={{
                        ...MONO,
                        mb: 0.75
                    }} data-testid="runner-env-file">
                        {caps.env_file}
                    </SspartText>
                )}
                {caps && caps.env_keys.length > 0 ? (
                    <>
                        <SspartStack direction="row" spacing={0.25} useFlexGap sx={{ flexWrap: 'wrap', mb: 0.5 }}>
                            {caps.env_keys.map((k) => (
                                <SspartBadge key={k} variant='outline'>{k}</SspartBadge>
                            ))}
                        </SspartStack>
                        <SspartText
                            variant='caption'
                            as='p'
                            sx={{
                                ...MUTED
                            }}>Values stay on this machine. Atlas only sees the names.</SspartText>
                    </>
                ) : (
                    <SspartText sx={MUTED}>
                        No variables yet. Add KEY=VALUE lines to{' '}
                        <Box component="code" sx={MONO}>
                            {caps?.env_file || '~/.atlas-runner/<name>/env'}
                        </Box>{' '}
                        (chmod 600), then press Re-check.
                    </SspartText>
                )}
            </Section>

            <Section title="Labels">
                {editing ? (
                    <LabelsEditor r={r} onDone={() => setEditing(false)} />
                ) : r.labels.length > 0 ? (
                    <SspartStack direction="row" spacing={0.25} useFlexGap sx={{ flexWrap: 'wrap' }}>
                        {r.labels.map((l) => (
                            <SspartBadge key={l} variant='outline'>{l}</SspartBadge>
                        ))}
                    </SspartStack>
                ) : (
                    <SspartText sx={MUTED}>No labels.</SspartText>
                )}
            </Section>

            <Section title="Checkouts">
                {r.checkouts.length === 0 ? (
                    <SspartText sx={MUTED}>No checkouts on this runner yet.</SspartText>
                ) : (
                    <SspartSimpleTable
                        label="Checkouts"
                        rows={r.checkouts}
                        getRowId={(c) => `${c.repo_id}-${c.path}`}
                        columns={[
                            { field: 'repo_name', header: 'Repo' },
                            {
                                field: 'project_name',
                                header: 'Project',
                                render: (c) => <RouterLink href={`/projects/${c.project_id}`}>{c.project_name}</RouterLink>,
                            },
                            { field: 'path', header: 'Path', mono: true },
                            {
                                field: 'clone_status',
                                header: 'Status',
                                render: (c) => <CloneStatusChip status={c.clone_status === 'failed' ? 'error' : c.clone_status} />,
                            },
                            {
                                field: 'last_fetch_at',
                                header: 'Last fetch',
                                render: (c) => (c.last_fetch_at ? new Date(c.last_fetch_at).toLocaleString() : '—'),
                            },
                        ]}
                    />
                )}
            </Section>

            <Section title="Recent runs">
                {r.recent_runs.length === 0 ? (
                    <SspartText sx={MUTED}>No runs on this runner yet.</SspartText>
                ) : (
                    <SspartSimpleTable
                        label="Recent runs"
                        rows={r.recent_runs}
                        columns={[
                            {
                                field: 'item_title',
                                header: 'Task',
                                render: (run) =>
                                    run.item_id ? (
                                        <RouterLink href={itemPath(run.item_type ?? 'task', run.item_id)}>
                                            {run.item_title ?? run.item_id}
                                        </RouterLink>
                                    ) : (
                                        run.workflow_name
                                    ),
                            },
                            { field: 'status', header: 'Status', render: (run) => <WorkflowRunStatusChip status={run.status} /> },
                            { field: 'started_at', header: 'Started', render: (run) => new Date(run.started_at).toLocaleString() },
                            {
                                field: 'id',
                                header: 'Run',
                                render: (run) => <RouterLink href={`/workflows/${run.workflow_id}/runs/${run.id}`}>Open run</RouterLink>,
                            },
                        ]}
                    />
                )}
            </Section>
        </Box>
    );
}
