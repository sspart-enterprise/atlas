// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SspartToaster } from '@sspart/ui/feedback';
import { getToasts } from '@sspart/ui/feedback-store';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { useToast } from './useToast.js';

describe('useToast', () => {
    it.each([
        ["Couldn't save APL-1", 'error'],
        ['Could not load tasks', 'error'],
        ['Jira sync failed', 'error'],
        ['Clipboard blocked', 'error'],
        ['Branch copied', 'success'],
        ['Setup scripts saved for web', 'success'],
    ])('"%s" is a %s', (message, tone) => {
        useToast().show({ message });
        expect(getToasts()).toMatchObject([{ message, tone }]);
    });

    it('a given tone wins over the wording', () => {
        useToast().show({ message: 'Someone else saved this', tone: 'warning' });
        expect(getToasts()[0]?.tone).toBe('warning');
    });

    it('shows the message, its detail and an action that dismisses it', async () => {
        const onClick = vi.fn();
        renderWithProviders(<SspartToaster />);
        act(() => useToast().show({ message: 'Saved', detail: 'extra', action: { label: 'Undo', onClick } }));
        expect(screen.getByText('Saved')).toBeInTheDocument();
        expect(screen.getByText('extra')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(onClick).toHaveBeenCalled();
        expect(getToasts()).toEqual([]);
    });
});
