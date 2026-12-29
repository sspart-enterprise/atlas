// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeAgent } from '../test-utils/factories.js';
import { WorkItemTable, type WorkItemTableRow } from './WorkItemTable.js';

const row = (over: Partial<WorkItemTableRow> = {}): WorkItemTableRow => ({
    id: 'ATL-1',
    kind: 'sub_task',
    shortId: 'ATL-1',
    title: 'Hello',
    status: 'ready',
    assignee_agent_id: null,
    reporter_agent_id: null,
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
});
function show(props: Partial<Parameters<typeof WorkItemTable>[0]> = {}) {
    return renderWithProviders(
        <Routes>
            <Route
                path="/"
                element={
                    <WorkItemTable
                        title="Sub-tasks"
                        rows={[row()]}
                        agentsById={new Map()}
                        ownerName="Pat"
                        ownerAccent="#0A0A0A"
                        {...props}
                    />
                }
            />
            <Route path="/sub-tasks/:id" element={<>sub-task page</>} />
            <Route path="/tasks/:id" element={<>task page</>} />
        </Routes>
    );
}

const origMatchMedia = window.matchMedia;
afterEach(() => {
    window.matchMedia = origMatchMedia;
});

describe('WorkItemTable', () => {
    it('shows the title, count, header slot, labels and people', async () => {
        show({
            rows: [row({ labels: ['dev', 'qa'], reporter_agent_id: 'a1', assignee_agent_id: 'gone' })],
            agentsById: new Map([['a1', makeAgent({ id: 'a1', name: 'Alice' })]]),
            headerRight: <button>Add</button>,
        });
        expect(await screen.findByRole('link', { name: 'Hello' })).toHaveAttribute('href', '/sub-tasks/ATL-1');
        expect(screen.getByText('Sub-tasks')).toBeInTheDocument();
        expect(screen.getByText('· 1')).toBeInTheDocument();
        for (const text of ['dev', 'qa', 'Alice', 'Pat']) expect(screen.getByText(text)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
    });

    it('a row opens the page of its kind', async () => {
        show({ rows: [row({ kind: 'task' })] });
        await userEvent.click(await screen.findByText('ATL-1'));
        expect(await screen.findByText('task page')).toBeInTheDocument();
    });

    it('a row action runs without opening the row', async () => {
        const onClick = vi.fn();
        show({ rowActions: () => [{ label: 'Unlink', icon: 'unlink', onClick }] });
        await userEvent.click(await screen.findByRole('button', { name: 'Unlink Hello' }));
        expect(onClick).toHaveBeenCalledOnce();
        expect(screen.queryByText('sub-task page')).not.toBeInTheDocument();
    });

    it('empty: says so, or draws nothing with hideWhenEmpty', async () => {
        const { unmount } = show({ rows: [] });
        expect(await screen.findByText('No sub-tasks yet.')).toBeInTheDocument();
        unmount();
        show({ rows: [], hideWhenEmpty: true });
        expect(screen.queryByText('Sub-tasks')).not.toBeInTheDocument();
    });

    it('past 50 rows it pages, and every row is reachable', async () => {
        show({ rows: Array.from({ length: 120 }, (_, i) => row({ id: `ATL-${i + 1}`, title: `Row ${i + 1}` })) });
        expect(await screen.findByText('Row 50')).toBeInTheDocument();
        expect(screen.queryByText('Row 51')).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Go to page 3' }));
        expect(await screen.findByText('Row 120')).toBeInTheDocument();
    });

    it('on a phone: a card with one link and no row action', async () => {
        window.matchMedia = vi.fn().mockImplementation((query: string) => ({
            matches: query.includes('(max-width'),
            media: query,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        }));
        show({
            rows: [row({ status: 'in_progress' })],
            rowActions: () => [{ label: 'Unlink', icon: 'unlink', onClick: vi.fn() }],
        });
        const card = await screen.findByTestId('sspart-table-card');
        expect(within(card).getByText('In Progress')).toBeInTheDocument();
        expect(within(card).queryAllByRole('button')).toHaveLength(0);
        await userEvent.click(within(card).getByRole('link', { name: 'Hello' }));
        expect(await screen.findByText('sub-task page')).toBeInTheDocument();
    });
});
