// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartSelect } from '@sspart/ui/inputs';
import { SspartCard, SspartText } from '@sspart/ui/layout';
import { runnerEnvApi } from '../api/runner-env.js';
import { useRunners } from '../hooks/useRunners.js';

const MACHINE = "The machine's own login";
const TYPE = { app: 'bot', gh: 'GitHub login' } as const;

/**
 * Which git identity my work uses on my runners (ADR 0066): in one project, or
 * without `projectId` my default. Personal: it changes nothing for other people.
 */
export function GitIdentityCard({ projectId }: { projectId?: string }) {
    const qc = useQueryClient();
    const { data: choices, error } = useQuery({ queryKey: ['git-identities'], queryFn: runnerEnvApi.gitIdentities });
    const { data: runners } = useRunners('mine');
    const save = useMutation({
        mutationFn: (value: string) =>
            value === 'default' && projectId ? runnerEnvApi.clearGitIdentity(projectId) : runnerEnvApi.setGitIdentity(projectId ?? null, value === 'machine' ? null : value.slice(3)),
        onSettled: () => qc.invalidateQueries({ queryKey: ['git-identities'] }),
    });
    if (error) return <SspartAlert tone="error">{error.message}</SspartAlert>;
    if (!choices || !runners) return null;

    const found = new Map<string, { type: 'app' | 'gh'; on: string[] }>();
    for (const r of runners.filter((x) => !x.revoked_at)) {
        for (const i of r.capabilities?.git_identities ?? []) found.set(i.name, { type: i.type, on: [...(found.get(i.name)?.on ?? []), r.name] });
    }
    const own = projectId === undefined ? choices.default : choices.projects[projectId];
    const value = own === undefined ? 'default' : own === null ? 'machine' : `id:${own}`;
    const effective = own === undefined ? choices.default : own;
    const missing = effective !== null && !found.has(effective);
    const options = [
        ...(projectId === undefined ? [] : [{ value: 'default', label: `My default (${choices.default ?? MACHINE})` }]),
        { value: 'machine', label: MACHINE },
        ...[...found].map(([name, i]) => ({ value: `id:${name}`, label: `${name} (${TYPE[i.type]} on ${i.on.join(', ')})` })),
        // Still shown, so the choice on screen is the one in force.
        ...(own && !found.has(own) ? [{ value: `id:${own}`, label: `${own} (on none of your runners)` }] : []),
    ];
    return (
        <SspartCard as="section" sx={{ mb: 1.5 }}>
            <SspartText variant="h6" as="h2">
                {projectId === undefined ? 'Default git identity' : 'My git identity'}
            </SspartText>
            <SspartText variant="body3" tone="secondary" sx={{ mt: 0.25, mb: 1 }}>
                {projectId === undefined
                    ? 'Who your Tasks clone, commit, push and open pull requests as on GitHub, unless a project says otherwise.'
                    : 'Who your Tasks in this project clone, commit, push and open pull requests as on GitHub. Only you see and use this choice.'}
            </SspartText>
            {save.error && <SspartAlert tone="error">{save.error.message}</SspartAlert>}
            {missing && <SspartAlert tone="warning">None of your runners has “{effective}”, so your Tasks wait until one does.</SspartAlert>}
            <SspartSelect
                label="Work as"
                value={value}
                disabled={save.isPending}
                hint={found.size === 0 ? 'Add one on your machine: atlas-runner identity add --name <runner> --bot <folder>, or --gh <login>. Then press Re-check on the runner page.' : 'Keys and logins stay on your machine.'}
                onChange={(v) => save.mutate(v)}
                options={options}
            />
        </SspartCard>
    );
}
