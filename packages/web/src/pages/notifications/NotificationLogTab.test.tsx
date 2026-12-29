// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { NotificationLogTab } from './NotificationLogTab.js';
import { makePreferences } from '../../test-utils/factories.js';

// The Content component is heavy and uses many hooks. The tab wrapper
// is now a pure passthrough — verify it forwards to Content rather than
// re-rendering its internal logic. Mocking the Content keeps the test
// stable against future Content-internal refactors.
vi.mock('./NotificationLogTabContent.js', () => ({
    NotificationLogTabContent: (props: unknown) => (
        <div data-testid="nlt-content" data-props={JSON.stringify(props)} />
    ),
}));

describe('NotificationLogTab', () => {
    it('renders NotificationLogTabContent with the forwarded props', () => {
        const { getByTestId } = renderWithProviders(
            <NotificationLogTab prefs={undefined} allRows={[]} />
        );
        const stub = getByTestId('nlt-content');
        expect(stub).toBeInTheDocument();
        const props = JSON.parse(stub.dataset['props'] ?? '{}');
        expect(props).toEqual({ allRows: [] });
    });

    it('forwards preferences when provided', () => {
        const prefs = makePreferences({ notify_chat_id: '42' });
        const { getByTestId } = renderWithProviders(
            <NotificationLogTab prefs={prefs} allRows={[{ id: 7 } as never]} />
        );
        const props = JSON.parse(getByTestId('nlt-content').dataset['props'] ?? '{}');
        expect(props.prefs).toEqual(prefs);
        expect(props.allRows).toEqual([{ id: 7 }]);
    });
});
