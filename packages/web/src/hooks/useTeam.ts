// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo } from 'react';
import {
    useInfiniteQuery,
    useMutation,
    useQueries,
    useQuery,
    useQueryClient,
} from '@tanstack/react-query';
import { PROJECT_ROLES, type IUser, type OrgRole, type ProjectRole, type UserStatus } from '@atlas/shared';
import { api } from '../api/api.js';
import { useCurrentUser } from './useAuth.js';

// People, project members, and the caller's role on a project.

const USERS_KEY = ['users'] as const;
const ADMIN_USERS_KEY = ['admin', 'users'] as const;
const membersKey = (projectId: string) => ['projects', projectId, 'members'] as const;
const TEAMS_KEY = ['teams'] as const;
const ADMIN_TEAMS_KEY = ['admin', 'teams'] as const;

/** Every active person (pickers, activity names). */
export function useUsers() {
    return useQuery({
        queryKey: USERS_KEY,
        queryFn: () => api.users.list(),
        staleTime: 5 * 60_000,
    });
}

/** id → the person's name and accent colour, for owner chips. */
export function useUserChips(): (id: string | null | undefined) => { name: string; accent_color: string } | null {
    const { data } = useUsers();
    return useMemo(() => {
        const byId = new Map((data ?? []).map((u: IUser) => [u.id, { name: u.display_name, accent_color: u.accent_color }]));
        return (id) => (id ? (byId.get(id) ?? null) : null);
    }, [data]);
}

/** id → display name, for "who did it" in activity and owner chips. */
export function useUserNames(): (id: string | null | undefined) => string | null {
    const { data } = useUsers();
    const byId = new Map((data ?? []).map((u: IUser) => [u.id, u.display_name]));
    return (id) => (id ? (byId.get(id) ?? null) : null);
}

export function useAdminUsers() {
    return useQuery({ queryKey: ADMIN_USERS_KEY, queryFn: () => api.admin.users() });
}

function useInvalidateUsers() {
    const qc = useQueryClient();
    return () => {
        void qc.invalidateQueries({ queryKey: ADMIN_USERS_KEY });
        void qc.invalidateQueries({ queryKey: USERS_KEY });
    };
}

export function useCreateUser() {
    const invalidate = useInvalidateUsers();
    return useMutation({
        mutationFn: (data: {
            email: string;
            display_name: string;
            org_role: OrgRole;
            password?: string;
        }) => api.admin.createUser(data),
        onSuccess: invalidate,
    });
}

export function useUpdateUser() {
    const invalidate = useInvalidateUsers();
    return useMutation({
        mutationFn: ({ id, ...data }: { id: string; org_role?: OrgRole; status?: UserStatus; manager_id?: string | null; password?: string }) =>
            api.admin.updateUser(id, data),
        onSuccess: invalidate,
    });
}

/** Newest first; `fetchNextPage` asks for the entries before the oldest one shown. */
export function useAuditLog(f: { action?: string; from?: string; to?: string }, enabled = true) {
    return useInfiniteQuery({
        enabled,
        queryKey: ['admin', 'audit', f.action ?? '', f.from ?? '', f.to ?? ''],
        queryFn: ({ pageParam }) =>
            api.admin.audit({
                ...f,
                ...(pageParam ? { before: pageParam } : {}),
            }),
        initialPageParam: null as string | null,
        getNextPageParam: (last) => last.next_before,
    });
}

export function useProjectMembers(projectId: string | undefined) {
    return useQuery({
        queryKey: membersKey(projectId ?? ''),
        queryFn: () => api.members.list(projectId as string),
        enabled: Boolean(projectId),
    });
}

function useInvalidateMembers(projectId: string) {
    const qc = useQueryClient();
    return () => void qc.invalidateQueries({ queryKey: membersKey(projectId) });
}

export function useAddMember(projectId: string) {
    const invalidate = useInvalidateMembers(projectId);
    return useMutation({
        mutationFn: ({ userId, role }: { userId: string; role: ProjectRole }) =>
            api.members.add(projectId, userId, role),
        onSuccess: invalidate,
    });
}

export function useUpdateMember(projectId: string) {
    const invalidate = useInvalidateMembers(projectId);
    return useMutation({
        mutationFn: ({ userId, role }: { userId: string; role: ProjectRole }) =>
            api.members.update(projectId, userId, role),
        onSuccess: invalidate,
    });
}

export function useRemoveMember(projectId: string) {
    const invalidate = useInvalidateMembers(projectId);
    return useMutation({
        mutationFn: (userId: string) => api.members.remove(projectId, userId),
        onSuccess: invalidate,
    });
}

export interface IProjectAccess {
    role: ProjectRole | null;
    canWrite: boolean;
    canAdmin: boolean;
}

const access = (role: ProjectRole | null): IProjectAccess => ({
    role,
    canWrite: role === 'admin' || role === 'member',
    canAdmin: role === 'admin',
});

/**
 * The caller's role on each of several projects (cross-project lists). Reads
 * the same members queries as `useProjectRole`, so they share one cache.
 */
export function useProjectRoles(
    projectIds: readonly (string | null | undefined)[]
): (projectId: string | null | undefined) => IProjectAccess {
    const me = useCurrentUser();
    // AuthGate renders the shell only once `me` is loaded; without it (an
    // isolated component) nothing is hidden. The server enforces either way.
    const isOrgAdmin = !me || me.org_role === 'admin';
    const ids = isOrgAdmin ? [] : [...new Set(projectIds.filter((p): p is string => Boolean(p)))];
    const results = useQueries({
        queries: ids.map((id) => ({
            queryKey: membersKey(id),
            queryFn: () => api.members.list(id),
        })),
    });
    return (projectId) => {
        if (isOrgAdmin) return access('admin');
        const i = projectId ? ids.indexOf(projectId) : -1;
        // A person can hold a direct and a team grant; the higher wins (as on the server).
        const mine = (results[i]?.data ?? []).filter((m) => m.user_id === me?.id).map((m) => m.role);
        return access(PROJECT_ROLES.find((r) => mine.includes(r)) ?? null);
    };
}

/**
 * The caller's role on a project: org admins hold `admin` everywhere. Controls
 * a role lacks are hidden, not greyed. `null` while loading.
 */
export function useProjectRole(projectId: string | undefined): IProjectAccess {
    return useProjectRoles([projectId])(projectId);
}

/** Team names, for the project Team picker. */
export function useTeams() {
    return useQuery({ queryKey: TEAMS_KEY, queryFn: () => api.teams.list() });
}

/** Admin → Teams: every team with its people and projects. */
export function useAdminTeams() {
    return useQuery({ queryKey: ADMIN_TEAMS_KEY, queryFn: () => api.admin.teams() });
}

// A team change moves who can open which project: members lists and roles too.
function useInvalidateTeams() {
    const qc = useQueryClient();
    return () => {
        void qc.invalidateQueries({ queryKey: ADMIN_TEAMS_KEY });
        void qc.invalidateQueries({ queryKey: TEAMS_KEY });
        void qc.invalidateQueries({ queryKey: ['projects'] });
    };
}

export function useCreateTeam() {
    const invalidate = useInvalidateTeams();
    return useMutation({
        mutationFn: (input: { name: string; idp_group: string | null }) => api.admin.createTeam(input),
        onSuccess: invalidate,
    });
}

export function useUpdateTeam() {
    const invalidate = useInvalidateTeams();
    return useMutation({
        mutationFn: ({ id, ...input }: { id: string; name: string; idp_group: string | null }) => api.admin.updateTeam(id, input),
        onSuccess: invalidate,
    });
}

export function useDeleteTeam() {
    const invalidate = useInvalidateTeams();
    return useMutation({ mutationFn: (id: string) => api.admin.deleteTeam(id), onSuccess: invalidate });
}

export function useSetTeamMember() {
    const invalidate = useInvalidateTeams();
    return useMutation({
        mutationFn: ({ teamId, userId, role }: { teamId: string; userId: string; role: ProjectRole }) =>
            api.admin.setTeamMember(teamId, userId, role),
        onSuccess: invalidate,
    });
}

export function useRemoveTeamMember() {
    const invalidate = useInvalidateTeams();
    return useMutation({
        mutationFn: ({ teamId, userId }: { teamId: string; userId: string }) => api.admin.removeTeamMember(teamId, userId),
        onSuccess: invalidate,
    });
}

/** Move a project into a team (or out, with null). */
export function useSetProjectTeam(projectId: string) {
    const invalidate = useInvalidateTeams();
    return useMutation({
        mutationFn: (teamId: string | null) => api.projects.update(projectId, { team_id: teamId }),
        onSuccess: invalidate,
    });
}

/** Org admins only: let this project's Tasks run on shared runners. */
export function useSetProjectSharedRunners(projectId: string) {
    const invalidate = useInvalidateTeams();
    return useMutation({
        mutationFn: (on: boolean) => api.projects.update(projectId, { shared_runners: on }),
        onSuccess: invalidate,
    });
}