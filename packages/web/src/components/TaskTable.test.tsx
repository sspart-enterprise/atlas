import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeAgent, makeProject, makeTaskListItem } from '../test-utils/factories.js';
import { TaskTable } from './TaskTable.js';

const origMatchMedia = window.matchMedia;
afterEach(() => {
    window.matchMedia = origMatchMedia;
});
function onPhone() {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('(max-width'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }));
}

function show(props: Partial<Parameters<typeof TaskTable>[0]> = {}) {
    const ui = (extra: typeof props = {}) => (
        <Routes>
            <Route
                path="/"
                element={
                    <TaskTable
                        rows={[
                            makeTaskListItem({ id: 'ATL-1', title: 'Alpha' }),
                            makeTaskListItem({ id: 'ATL-2', title: 'Beta' }),
                        ]}
                        projects={[]}
                        agents={[]}
                        ownerName="Owner"
                        ownerAccent="#0A0A0A"
                        {...props}
                        {...extra}
                    />
                }
            />
            <Route path="/tasks/:id" element={<>task page</>} />
        </Routes>
    );
    return { ui, ...renderWithProviders(ui()) };
}
const many = (n: number) =>
    Array.from({ length: n }, (_, i) =>
        makeTaskListItem({ id: `ATL-${i + 1}`, title: `Item ${i + 1}`, updated_at: '2026-01-01T00:00:00Z' })
    );
const ids = () =>
    screen
        .getAllByRole('row')
        .map((r) => /ATL-\d+/.exec(r.textContent ?? '')?.[0])
        .filter(Boolean);
const header = (name: string) => screen.findByRole('columnheader', { name: new RegExp(`^${name}`) });

describe('TaskTable', () => {
    it('shows the columns, and an agent or the owner for each person', async () => {
        show({
            rows: [
                makeTaskListItem({ id: 'ATL-1', title: 'Alpha', reporter_agent_id: 'coder', assignee_agent_id: 'gone', is_test: true }),
            ],
            agents: [makeAgent({ id: 'coder', name: 'Coder' })],
            ownerName: 'Pat',
        });
        for (const h of ['ID', 'Task', 'Sub-tasks', 'Reporter', 'Assignee', 'Status', 'Updated']) {
            expect(await header(h)).toBeInTheDocument();
        }
        expect(screen.getByText('Coder')).toBeInTheDocument();
        // An agent that is no longer there reads as the owner.
        expect(screen.getByText('Pat')).toBeInTheDocument();
        expect(screen.getByRole('img', { name: 'Test item' })).toBeInTheDocument();
    });

    it('names the project only when it is in the list', async () => {
        show({
            rows: [
                makeTaskListItem({ id: 'ATL-1', title: 'Alpha', project_id: 'p1' }),
                makeTaskListItem({ id: 'ATL-2', title: 'Beta', project_id: 'other' }),
            ],
            projects: [makeProject({ id: 'p1', name: 'Known' })],
        });
        expect(await screen.findAllByText('Known')).toHaveLength(1);
    });

    it('newest first, then sorts by ID (as numbers) and by title from the headers', async () => {
        show({
            rows: [
                makeTaskListItem({ id: 'ATL-10', title: 'Alpha', updated_at: '2026-01-01T00:00:00Z' }),
                makeTaskListItem({ id: 'ATL-2', title: 'Bravo', updated_at: '2026-03-01T00:00:00Z' }),
                makeTaskListItem({ id: 'ATL-1', title: 'Charlie', updated_at: '2026-02-01T00:00:00Z' }),
            ],
        });
        await header('ID');
        expect(ids()).toEqual(['ATL-2', 'ATL-1', 'ATL-10']);
        await userEvent.click(screen.getByText('ID'));
        expect(ids()).toEqual(['ATL-1', 'ATL-2', 'ATL-10']);
        await userEvent.click(screen.getByText('Task'));
        expect(ids()).toEqual(['ATL-10', 'ATL-2', 'ATL-1']);
        await userEvent.click(screen.getByText('Task'));
        expect(ids()).toEqual(['ATL-1', 'ATL-2', 'ATL-10']);
        // A third click drops the sort: the order the page gave.
        await userEvent.click(screen.getByText('Task'));
        expect(ids()).toEqual(['ATL-10', 'ATL-2', 'ATL-1']);
    });

    it('a row opens its Task by click, and from the keyboard by its link', async () => {
        const { unmount } = show();
        await userEvent.click(await screen.findByText('ATL-1'));
        expect(await screen.findByText('task page')).toBeInTheDocument();
        unmount();
        show();
        (await screen.findByRole('link', { name: 'Beta' })).focus();
        await userEvent.keyboard('{Enter}');
        expect(await screen.findByText('task page')).toBeInTheDocument();
    });

    it('pages of 20, more rows on request, and back to page 1 on a new sort', async () => {
        show({ rows: many(45) });
        await header('ID');
        expect(ids()).toHaveLength(20);
        expect(screen.getByText(/Showing 1–20 of 45/)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Go to page 3' }));
        expect(screen.getByText(/Showing 41–45 of 45/)).toBeInTheDocument();
        expect(ids()).toHaveLength(5);
        await userEvent.click(screen.getByText('ID'));
        expect(screen.getByText(/Showing 1–20 of 45/)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('combobox', { name: 'Rows' }));
        await userEvent.click(screen.getByRole('option', { name: '50' }));
        expect(ids()).toHaveLength(45);
    });

    it('a filter that leaves fewer pages shows the last one, not an empty page', async () => {
        const { ui, rerender } = show({ rows: many(45) });
        await header('ID');
        await userEvent.click(screen.getByRole('button', { name: 'Go to page 3' }));
        rerender(ui({ rows: many(25) }));
        expect(screen.getByText(/Showing 21–25 of 25/)).toBeInTheDocument();
        expect(ids()).toHaveLength(5);
    });

    it('no footer when one page holds everything', async () => {
        show();
        await header('ID');
        expect(screen.queryByText(/Showing/)).not.toBeInTheDocument();
    });

    it('empty: says so, with New task when the viewer can create one', async () => {
        const onCreate = vi.fn();
        const { ui, rerender } = show({ rows: [], onCreate });
        expect(await screen.findByText('No tasks match this view.')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'New task' }));
        expect(onCreate).toHaveBeenCalled();
        rerender(ui({ onCreate: undefined }));
        expect(screen.queryByRole('button', { name: 'New task' })).not.toBeInTheDocument();
    });

    describe('selection column', () => {
        it('is absent without onToggleSelect', async () => {
            show();
            await header('ID');
            expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        });

        it('a checkbox toggles its row and does not open it', async () => {
            const onToggleSelect = vi.fn();
            show({ onToggleSelect, selectedIds: new Set(['ATL-2']) });
            expect(await screen.findByRole('checkbox', { name: 'Select ATL-2' })).toBeChecked();
            await userEvent.click(screen.getByRole('checkbox', { name: 'Select ATL-1' }));
            expect(onToggleSelect).toHaveBeenCalledWith('ATL-1');
            expect(screen.queryByText('task page')).not.toBeInTheDocument();
        });

        it('a row selectable() rejects has none', async () => {
            show({ onToggleSelect: vi.fn(), selectable: (r) => r.id !== 'ATL-2' });
            expect(await screen.findByRole('checkbox', { name: 'Select ATL-1' })).toBeInTheDocument();
            expect(screen.queryByRole('checkbox', { name: 'Select ATL-2' })).not.toBeInTheDocument();
        });
    });

    describe('on a phone', () => {
        it('draws cards: newest first, status and project on them, the whole card opens the Task', async () => {
            onPhone();
            show({
                rows: [
                    makeTaskListItem({ id: 'ATL-1', title: 'Older', project_id: 'p1', updated_at: '2026-01-01T00:00:00Z' }),
                    makeTaskListItem({ id: 'ATL-2', title: 'Newer', status: 'in_progress', updated_at: '2026-02-01T00:00:00Z' }),
                ],
                projects: [makeProject({ id: 'p1', name: 'Known' })],
                onToggleSelect: vi.fn(),
            });
            const cards = await screen.findAllByTestId('sspart-table-card');
            expect(cards.map((c) => /Older|Newer/.exec(c.textContent ?? '')?.[0])).toEqual(['Newer', 'Older']);
            expect(within(cards[0]!).getByText('In Progress')).toBeInTheDocument();
            expect(within(cards[1]!).getByText('Known')).toBeInTheDocument();
            // Nothing focusable inside a card that is itself a button (axe nested-interactive).
            expect(within(cards[0]!).queryAllByRole('link')).toHaveLength(0);
            expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
            cards[1]!.focus();
            await userEvent.keyboard('{Enter}');
            expect(await screen.findByText('task page')).toBeInTheDocument();
        });

        it('pages too, so 2,000 Tasks never draw at once', async () => {
            onPhone();
            show({ rows: many(60) });
            expect(await screen.findAllByTestId('sspart-table-card')).toHaveLength(20);
            expect(screen.getByText(/Showing 1–20 of 60/)).toBeInTheDocument();
        });
    });
});
