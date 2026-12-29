// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ExternalNotificationProvider, IUser, IUserPreferences } from '@atlas/shared';
import { api, type UpdatePreferencesInput } from '../api/api.js';
import { CURRENT_USER_KEY } from './useAuth.js';

const KEY = ['preferences'] as const;

export const PROVIDER_LABEL: Record<ExternalNotificationProvider, string> = {
    telegram: 'Telegram',
    teams: 'Microsoft Teams',
    slack: 'Slack',
    email: 'Email',
};

/**
 * Is the ACTIVE provider's channel configured (Telegram: token + chat id;
 * Teams and Slack: webhook; Email: a passed test)? Secrets are masked, so only the `_set` flags can answer.
 * A Telegram token left behind after a switch to Teams does not count.
 */
export function isExternalChannelConnected(prefs: IUserPreferences | undefined): boolean {
    if (!prefs) return false;
    // Email has no stored secret: the org's mail server is invisible here, so only a passed test counts.
    if (prefs.notify_provider === 'email') return prefs.notify_last_test_ok === 1;
    return prefs.notify_provider !== 'telegram'
        ? prefs.notify_webhook_set
        : prefs.notify_token_set && !!prefs.notify_chat_id;
}

export function usePreferences() {
    return useQuery({ queryKey: KEY, queryFn: () => api.preferences.get() });
}

export function useUpdatePreferences() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: UpdatePreferencesInput) => api.preferences.update(data),
        // Name and accent live on the user, which every avatar reads: paint
        // them before the round trip so the picker feels instant on mobile.
        onMutate: ({ display_name, accent_color }) => {
            const prev = qc.getQueryData<IUser>(CURRENT_USER_KEY);
            if (prev && (display_name !== undefined || accent_color !== undefined)) {
                qc.setQueryData<IUser>(CURRENT_USER_KEY, {
                    ...prev,
                    ...(display_name !== undefined ? { display_name } : {}),
                    ...(accent_color !== undefined ? { accent_color } : {}),
                });
            }
            return { prev };
        },
        onError: (_err, _data, ctx) => {
            if (ctx?.prev) qc.setQueryData(CURRENT_USER_KEY, ctx.prev);
        },
        onSuccess: (prefs) => {
            qc.setQueryData(KEY, prefs);
        },
    });
}
