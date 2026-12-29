// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import type { AuditAction } from '@atlas/shared';
import { api } from '../api/api.js';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useAdminUsers, useAuditLog } from '../hooks/useTeam.js';
import { AdminLogStreaming } from './AdminLogStreaming.js';
import { NotFound } from './NotFound.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartSpinner, SspartEmptyState } from '@sspart/ui/feedback';

import { SspartMenu } from '@sspart/ui/overlays';
import { SspartSelect, SspartTextField } from '@sspart/ui/inputs';

import { SspartSimpleTable } from '@sspart/ui/simple-table';
import { SspartText, SspartCard } from '@sspart/ui/layout';

const ACTIONS: AuditAction[] = [
    'auth.login',
    'auth.login_failed',
    'auth.logout',
    'auth.password_change',
    'setup.complete',
    'user.create',
    'user.update',
    'member.add',
    'member.update',
    'member.remove',
    'team.create',
    'team.update',
    'team.delete',
    'team.member.add',
    'team.member.update',
    'team.member.remove',
    'project.team',
    'sso.update',
    'scim_token.create',
    'scim_token.revoke',
    'org.update',
    'license.update',
    'secret.update',
    'secret.reveal',
    'credential.create',
    'credential.update',
    'credential.delete',
    'credential.reveal',
    'project.create',
    'project.delete',
    'repo.add',
    'repo.remove',
    'agent.create',
    'agent.delete',
    'agent.prompt_update',
    'workflow.create',
    'workflow.update',
    'workflow.delete',
    'workflow.start',
    'workflow.stop',
    'workflow.foreach_retry',
    'workflow.foreach_cancel_waiting',
    'run.delete',
    'cli_session.delete',
    'transcript.export',
    'guardrail.create',
    'guardrail.update',
    'guardrail.delete',
    'status.override',
    'budget.update',
    'email.update',
    'audit.export',
    'log_sink.create',
    'log_sink.update',
    'log_sink.delete',
    'log_sink.test',
    'config_repo.update',
    'config_repo.backup',
    'config_repo.restore',
    'oauth_app.update',
    'connection.add',
    'connection.remove',
];

/** Local-day bounds as instants: `to` is the midnight after `toDay`, so the last day is included whole. */
function dayRange(fromDay: string, toDay: string): { from?: string; to?: string } {
    const out: { from?: string; to?: string } = {};
    if (fromDay) out.from = new Date(`${fromDay}T00:00:00`).toISOString();
    if (toDay) {
        const d = new Date(`${toDay}T00:00:00`);
        d.setDate(d.getDate() + 1);
        out.to = d.toISOString();
    }
    return out;
}

/** Admin → Audit log: append-only, newest first, 50 at a time. */
export function AdminAudit() {
    useSetPageTitle('Audit log');
    const me = useCurrentUser();
    const [action, setAction] = useState('');
    const [fromDay, setFromDay] = useState('');
    const [toDay, setToDay] = useState('');
    const filter = useMemo(
        () => ({ ...(action ? { action } : {}), ...dayRange(fromDay, toDay) }),
        [action, fromDay, toDay],
    );
    // `min`/`max` are only hints and a date can be typed past them; the API would answer 400 (M6).
    const badRange = fromDay !== '' && toDay !== '' && toDay < fromDay;
    const { data, isLoading, error, hasNextPage, fetchNextPage, isFetchingNextPage } = useAuditLog(filter, !badRange);
    const entries = data?.pages.flatMap((p) => p.entries) ?? [];
    const { data: users } = useAdminUsers();
    const nameOf = (id: string | null) => (id ? (users?.find((u) => u.id === id)?.display_name ?? id) : 'System');

    if (me && me.org_role !== 'admin') return <NotFound />;
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="history"
                title="Audit log"
                subtitle="Sign-ins, people and membership changes, secrets and runs. Nothing here can be edited or deleted."
            />
            <AdminLogStreaming />
            <Box
                sx={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 1,
                    alignItems: 'flex-start',
                    mb: 1.5,
                    // The theme makes text fields full width: here they share the row and wrap when it is narrow.
                    '& > .MuiFormControl-root': { width: 'auto', flex: '1 1 180px', maxWidth: 260 },
                }}
            >
                <SspartSelect
                    label="Action"
                    value={action}
                    onChange={setAction}
                    options={[{
                        value: "",
                        label: 'All actions'
                    }, ...ACTIONS.map((a) => (
                        ({
                            value: a,
                            label: a
                        })
                    ))]} />
                <SspartTextField
                    type="date"
                    label="From"
                    value={fromDay}
                    onChange={setFromDay}
                    max={toDay || undefined} />
                <SspartTextField
                    type="date"
                    label="To"
                    value={toDay}
                    error={badRange ? 'To is before From' : null}
                    onChange={setToDay}
                    min={fromDay || undefined} />
                <SspartMenu
                    align="left"
                    items={[
                        { label: 'CSV', href: api.admin.auditExportUrl('csv', filter) },
                        { label: 'JSON (NDJSON)', href: api.admin.auditExportUrl('json', filter) },
                    ]}
                    trigger={(open, expanded) => (
                        <SspartButton
                            tone="neutral"
                            variant="outline"
                            icon="download"
                            disabled={badRange}
                            aria-haspopup="menu"
                            aria-expanded={expanded}
                            onClick={open}
                        >
                            Download
                        </SspartButton>
                    )}
                />
            </Box>
            {badRange ? (
                <SspartText variant='body3' tone='secondary' role="alert">
                    Pick a To date on or after the From date.
                </SspartText>
            ) : error ? (
                <SspartText variant='body3' tone='secondary' role="alert">
                    {error.message}
                </SspartText>
            ) : isLoading || !data ? (
                <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                    <SspartSpinner inline />
                </Box>
            ) : entries.length === 0 && (action || fromDay || toDay) ? (
                <SspartCard>
                    <SspartEmptyState
                        titleAs='p'
                        icon='filter'
                        title="No audit entries match"
                        description="Change the filters or the date range."
                        action={
                            <SspartButton
                                tone='neutral'
                                variant='outline'
                                onClick={() => {
                                    setAction('');
                                    setFromDay('');
                                    setToDay('');
                                }}>
                                Clear filters
                            </SspartButton>
                        } />
                </SspartCard>
            ) : entries.length === 0 ? (
                <SspartText variant='body3' tone='secondary'>No audit entries.</SspartText>
            ) : (
                <>
                    <SspartSimpleTable
                        label="Audit log"
                        rows={entries}
                        columns={[
                            {
                                field: 'created_at',
                                header: 'When',
                                nowrap: true,
                                render: (e) => new Date(e.created_at).toLocaleString(),
                            },
                            { field: 'user_id', header: 'Who', render: (e) => nameOf(e.user_id) },
                            { field: 'action', header: 'Action', mono: true },
                            {
                                field: 'target_type',
                                header: 'Target',
                                mono: true,
                                render: (e) => (e.target_type ? `${e.target_type} ${e.target_id ?? ''}` : ''),
                            },
                            {
                                field: 'detail',
                                header: 'Detail',
                                mono: true,
                                render: (e) => (
                                    <Box sx={{ wordBreak: 'break-all', minWidth: 240 }}>
                                        {Object.keys(e.detail).length > 0 ? JSON.stringify(e.detail) : ''}
                                    </Box>
                                ),
                            },
                        ]}
                    />
                    {hasNextPage && (
                        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 1.5 }}>
                            <SspartButton
                                tone='neutral'
                                variant='outline'
                                onClick={() => void fetchNextPage()}
                                disabled={isFetchingNextPage}>
                                Load more
                            </SspartButton>
                        </Box>
                    )}
                </>
            )}
        </Box>
    );
}
