// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Suspense, useState } from 'react';
import Box from '@mui/material/Box';
import type { IRunner } from '@atlas/shared';
import { GitIdentityCard } from '../components/GitIdentityCard.js';
import { ConfirmActionModal } from '../components/ConfirmActionModal.js';
import { PageHeader } from '../components/PageHeader.js';
import { RUNNER_INSTALL_COMMANDS_ID, RunnerInstallCommands, runnerInstallLines } from '../components/RunnerInstallCommands.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useRevokeRunner, useRunners } from '../hooks/useRunners.js';
import { COLOR } from '../theme/colors.js';
import { lazyNamed } from '../utils/lazyNamed.js';
import { NotFound } from './NotFound.js';
import { RowLink } from '../components/RouterLink.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert, SspartSpinner, SspartEmptyState } from '@sspart/ui/feedback';
import { SspartBadge } from '@sspart/ui/data';


import { SspartSimpleTable, type SspartSimpleColumn } from '@sspart/ui/simple-table';
import { SspartText, SspartCard } from '@sspart/ui/layout';

const EditRunnerDialog = lazyNamed(() => import('./EditRunnerDialog.js'), 'EditRunnerDialog');

const CLIS = ['claude', 'copilot', 'codex', 'gemini', 'opencode', 'gh', 'glab', 'git'] as const;

function statusOf(r: IRunner): { label: string; tone: 'success' | 'neutral' | 'error' } {
    if (r.revoked_at) return { label: 'Revoked', tone: 'error' };
    return r.status === 'online' ? { label: 'Online', tone: 'success' } : { label: 'Offline', tone: 'neutral' };
}

function RunnersTable({ runners, scope }: { runners: IRunner[]; scope: 'mine' | 'all' }) {
    const revoke = useRevokeRunner();
    const [editing, setEditing] = useState<IRunner | null>(null);
    const [revoking, setRevoking] = useState<IRunner | null>(null);
    return (
        <>
            <SspartSimpleTable
                label="Runners"
                rows={runners}
                columns={[
                    ...(scope === 'all' ? [PERSON_COLUMN] : []),
                    {
                        field: 'name',
                        header: 'Runner',
                        render: (r) => (
                            <>
                                <RowLink href={`/runners/${r.id}`}>{r.name}</RowLink>
                                <SspartText
                                    variant='caption'
                                    tone='secondary'
                                    as='p'
                                    sx={{
                                        overflowWrap: 'anywhere'
                                    }}>
                                    {r.hostname ?? '—'}
                                </SspartText>
                                {r.labels.length > 0 && <Badges labels={r.labels} />}
                            </>
                        ),
                    },
                    {
                        field: 'status',
                        header: 'Status',
                        render: (r) => <SspartBadge tone={statusOf(r).tone}>{statusOf(r).label}</SspartBadge>,
                    },
                    { field: 'os', header: 'OS' },
                    { field: 'capabilities', header: 'CLIs found', render: (r) => <ClisFound caps={r.capabilities} /> },
                    {
                        field: 'live_jobs',
                        header: 'Current jobs',
                        render: (r) =>
                            r.live_jobs.length === 0
                                ? 'Idle'
                                : r.live_jobs.map((j) => <div key={j.id}>{j.type}</div>),
                    },
                    {
                        field: 'last_seen_at',
                        header: 'Last seen',
                        render: (r) => (r.last_seen_at ? new Date(r.last_seen_at).toLocaleString() : 'Never'),
                    },
                ]}
                rowActions={(r) =>
                    r.revoked_at
                        ? []
                        : [
                              ...(scope === 'all'
                                  ? [{ label: 'Edit', icon: 'edit' as const, onClick: () => setEditing(r) }]
                                  : []),
                              {
                                  label: 'Revoke',
                                  icon: 'trash',
                                  destructive: true,
                                  disabled: revoke.isPending,
                                  onClick: () => setRevoking(r),
                              },
                          ]
                }
            />
            <ConfirmActionModal
                open={revoking !== null}
                title={`Revoke ${revoking?.name ?? ''}?`}
                body="It disconnects now and its jobs stop. To use the machine again, run atlas-runner configure there and approve it again."
                confirmLabel="Revoke runner"
                tone="destructive"
                busy={revoke.isPending}
                onCancel={() => setRevoking(null)}
                onConfirm={() => {
                    if (revoking) revoke.mutate(revoking.id);
                    setRevoking(null);
                }}
            />
            {editing && (
                <Suspense fallback={null}>
                    <EditRunnerDialog r={editing} onClose={() => setEditing(null)} />
                </Suspense>
            )}
        </>
    );
}

const PERSON_COLUMN: SspartSimpleColumn<IRunner> = {
    field: 'user_display_name',
    header: 'Person',
    render: (r) => (r.user_id === null ? <SspartBadge tone="brand">Shared</SspartBadge> : r.user_display_name),
};

function Badges({ labels }: { labels: readonly string[] }) {
    return (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.25, mt: 0.25 }}>
            {labels.map((l) => (
                <SspartBadge key={l} variant="outline">
                    {l}
                </SspartBadge>
            ))}
        </Box>
    );
}

function ClisFound({ caps }: { caps: IRunner['capabilities'] }) {
    if (!caps) return <Box sx={{ color: COLOR.text.secondary }}>Not connected yet</Box>;
    const loggedOut = [
        caps.gh && caps.logged_in.gh === false && 'GitHub',
        caps.glab && caps.logged_in.glab === false && 'GitLab',
    ].filter(Boolean);
    return (
        <>
            <Badges labels={[...(caps.simulated ? ['simulated'] : []), ...CLIS.filter((c) => caps[c])]} />
            {loggedOut.map((host) => (
                <SspartText
                    key={String(host)}
                    variant='caption'
                    tone='warning'
                    as='p'
                    sx={{
                        mt: 0.25
                    }}>
                    Your runner isn’t logged into {host}
                </SspartText>
            ))}
        </>
    );
}

function AddRunner() {
    return (
        <SspartCard
            sx={{
                mb: 1.5
            }}>
            <SspartText
                weight={600}
                sx={{
                    mb: 0.5
                }}>Add runner</SspartText>
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    mb: 0.75
                }}>
                A runner runs your Tasks on your machine with your own git, GitHub and AI CLI logins. Configure it once, then
                start it whenever you want Atlas to work for you. Each name is one runner. Needs Node 22 or newer.
            </SspartText>
            <RunnerInstallCommands />
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    mt: 0.5
                }}>
                Configure asks for the rest, checks git, gh and your AI CLI, then prints a code: open the link it shows and approve it
                as yourself while signed in here. It offers to start the runner; later, start it with{' '}
                <Box component="code">atlas-runner run --name &lt;name&gt;</Box>. Agent steps run your real AI CLIs;
                start it with <Box component="code">ATLAS_AI_ENABLED=false</Box> only for a simulated dry run.
            </SspartText>
        </SspartCard>
    );
}

const ADD_SHARED_RUNNER_ID = 'add-shared-runner';

function AddSharedRunner() {
    return (
        <SspartCard
            id={ADD_SHARED_RUNNER_ID}
            sx={{
                mb: 1.5
            }}>
            <SspartText
                weight={600}
                sx={{
                    mb: 0.5
                }}>Add a shared runner</SspartText>
            <SspartText variant='body3' tone='secondary'>
                A shared runner keeps Tasks moving when their owner’s machine is off. Install it on an always-on machine (Docker or systemd:
                see the install guide, section 6), then open the link it prints and tick “Shared runner”. Turn it on per project under
                Project → Members.
            </SspartText>
        </SspartCard>
    );
}

const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });

function NoRunners({ scope }: { scope: 'mine' | 'all' }) {
    if (scope === 'all') {
        return (
            <SspartCard>
                <SspartEmptyState
                    titleAs='p'
                    icon='server'
                    title="No runners connected"
                    description="People add their own runners from My runners. A shared runner keeps Tasks moving when their machines are off. The install guide (docs/guide/install.md, section 6) covers Docker and systemd."
                    action={
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            onClick={() => scrollTo(ADD_SHARED_RUNNER_ID)}>
                            Add a shared runner
                        </SspartButton>
                    } />
            </SspartCard>
        );
    }
    return (
        <SspartCard>
            <SspartEmptyState
                titleAs='p'
                icon='server'
                title="No runners yet"
                description="A runner does the work on your machine, with your own git, CLI logins and toolchains."
                action={
                    <SspartButton
                        onClick={() => {
                            scrollTo(RUNNER_INSTALL_COMMANDS_ID);
                            navigator.clipboard?.writeText(runnerInstallLines().join('\n')).catch(() => undefined);
                        }}>
                        Copy install commands
                    </SspartButton>
                } />
        </SspartCard>
    );
}

/** `/runners` (My runners) and `/admin/runners` (every runner, admins only) —. */
export function Runners({ scope = 'mine' }: { scope?: 'mine' | 'all' }) {
    useSetPageTitle(scope === 'all' ? 'All runners' : 'My runners');
    const me = useCurrentUser();
    const { data: runners, isLoading, error } = useRunners(scope);

    if (scope === 'all' && me && me.org_role !== 'admin') return <NotFound />;
    if (isLoading || !runners) {
        return (
            <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                {error ? <SspartAlert tone="error">{error.message}</SspartAlert> : <SspartSpinner inline />}
            </Box>
        );
    }
    const online = runners.some((r) => r.status === 'online' && !r.revoked_at);
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="dns"
                title={scope === 'all' ? 'All runners' : 'My runners'}
                subtitle={
                    scope === 'all'
                        ? 'Every runner connected to this install: each person’s, and shared runners with no owner.'
                        : 'Queued Tasks you own run on your runners first. With none free, they wait, or run on a shared runner if the project allows it.'
                }
            />
            {scope === 'mine' ? <AddRunner /> : <AddSharedRunner />}
            {scope === 'mine' && !online && runners.length > 0 && (
                <Box
                    sx={{
                        mb: 1
                    }}>
                    <SspartAlert>No runner online. Start{' '}<Box component="code">atlas-runner run</Box>{' '}on your machine.</SspartAlert>
                </Box>
            )}
            {runners.length === 0 && <NoRunners scope={scope} />}
            {runners.length > 0 && (
                <RunnersTable runners={runners} scope={scope} />
            )}
            {scope === 'mine' && runners.length > 0 && (
                <Box sx={{ mt: 1.5 }}>
                    <GitIdentityCard />
                </Box>
            )}
        </Box>
    );
}
