// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { server } from '../test-setup.js';
import { NotificationStatusPopover } from './NotificationStatusPopover.js';

function serve(settings: Record<string, unknown>, unread: number) {
    server.use(
        http.get('*/api/me/preferences', () => HttpResponse.json({ notify_provider: 'telegram', ...settings })),
        http.get('*/api/counts', () =>
            HttpResponse.json({ projects: 0, tasks: 0, queue: 0, agents: 0, notifications: unread })
        )
    );
}

const open = () => renderWithProviders(<NotificationStatusPopover anchorEl={document.body} open onClose={vi.fn()} />);

describe('NotificationStatusPopover', () => {
    it('names the sending provider, its endpoint and the unread count', async () => {
        serve(
            { notify_token_set: true, notify_chat_id: '42', notify_endpoint_label: '@atlas_bot' },
            3
        );
        open();
        expect(await screen.findByText('Sending via Telegram')).toBeInTheDocument();
        expect(screen.getByText('Connected to @atlas_bot.')).toBeInTheDocument();
        expect(await screen.findByText('3 unread notifications')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open notifications' })).toHaveAttribute('href', '/notifications?tab=in-app');
        expect(screen.getByRole('link', { name: 'Preferences' })).toHaveAttribute('href', '/settings?tab=notifications');
    });

    it('Teams set up but untested; one unread', async () => {
        serve({ notify_provider: 'teams', notify_webhook_set: true }, 1);
        open();
        expect(await screen.findByText('Sending via Microsoft Teams')).toBeInTheDocument();
        expect(screen.getByText('Set up, not tested yet.')).toBeInTheDocument();
        expect(await screen.findByText('1 unread notification')).toBeInTheDocument();
    });

    it('a Telegram token left behind after switching to Teams is not a channel', async () => {
        serve({ notify_provider: 'teams', notify_token_set: true, notify_chat_id: '42' }, 0);
        open();
        expect(await screen.findByText('No external channel')).toBeInTheDocument();
        expect(screen.getByText('No unread notifications')).toBeInTheDocument();
    });
});
