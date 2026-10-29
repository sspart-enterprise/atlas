import {
    useInfiniteQuery,
    useMutation,
    useQueries,
    useQuery,
    useQueryClient,
} from '@tanstack/react-query';
import type { IUser, OrgRole, ProjectRole, UserStatus } from '@atlas/shared';
import { api } from '../api/api.js';
import { useCurrentUser } from './useAuth.js';

// Spec §5 / §9: people, project members, and the caller's role on a project.

const USERS_KEY = ['users'] as const;
const ADMIN_USERS_KEY = ['admin', 'users'] as const;
const membersKey = (projectId: string) => ['projects', projectId, 'members'] as const;

/** Every active person (pickers, activity names). */
export function useUsers() {
    return useQuery({
        queryKey: USERS_KEY,
        queryFn: () => api.users.list(),
        staleTime: 5 * 60_000,
    });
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
        void qc.invalidateQueries({ queryKey: ['org-license'] });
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
        mutationFn: ({ id, ...data }: { id: string; org_role?: OrgRole; status?: UserStatus; manager_id?: string | null }) =>
            api.admin.updateUser(id, data),
        onSuccess: invalidate,
    });
}

/** Newest first; `fetchNextPage` asks for the entries before the oldest one shown. */
export function useAuditLog(action: string | undefined) {
    return useInfiniteQuery({
        queryKey: ['admin', 'audit', action ?? ''],
        queryFn: ({ pageParam }) =>
            api.admin.audit({
                ...(action ? { action } : {}),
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
        return access(results[i]?.data?.find((m) => m.user_id === me?.id)?.role ?? null);
    };
}

/**
 * The caller's role on a project: org admins hold `admin` everywhere. Controls
 * a role lacks are hidden, not greyed (spec §9). `null` while loading.
 */
export function useProjectRole(projectId: string | undefined): IProjectAccess {
    return useProjectRoles([projectId])(projectId);
}
