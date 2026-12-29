// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { EMPTY_FILTERS } from './searchViewModel.js';
import { SearchEmptyState } from './SearchEmptyState.js';

describe('SearchEmptyState', () => {
    it('renders and fires Create CTA', async () => {
        const onCreateTask = vi.fn();
        renderWithProviders(
            <SearchEmptyState
                filters={EMPTY_FILTERS}
                queryText={null}
                onDropStatus={vi.fn()}
                onDropProject={vi.fn()}
                onCreateTask={onCreateTask}
            />
        );
        expect(screen.getByText(/No Items Match/)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: /Create/ }));
        expect(onCreateTask).toHaveBeenCalled();
    });

    it('renders Drop status and Drop project when active', () => {
        renderWithProviders(
            <SearchEmptyState
                filters={{ ...EMPTY_FILTERS, status: 'ready', projectIds: ['p1'] }}
                queryText="status = ready"
                onDropStatus={vi.fn()}
                onDropProject={vi.fn()}
                onCreateTask={vi.fn()}
            />
        );
        expect(screen.getByRole('button', { name: /Drop the Status/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Different Project/ })).toBeInTheDocument();
    });

    it('shows queryText code block when queryText is provided (supplemental truthy branch)', () => {
        renderWithProviders(
            <SearchEmptyState
                filters={EMPTY_FILTERS}
                queryText="type = task"
                onDropStatus={vi.fn()}
                onDropProject={vi.fn()}
                onCreateTask={vi.fn()}
            />
        );
        expect(screen.getByText('type = task')).toBeInTheDocument();
    });

    it('createLabel defaults to "Task" when no type is filtered', () => {
        renderWithProviders(
            <SearchEmptyState
                filters={EMPTY_FILTERS}
                queryText={null}
                onDropStatus={vi.fn()}
                onDropProject={vi.fn()}
                onCreateTask={vi.fn()}
            />
        );
        expect(screen.getByRole('button', { name: /Create a Task/ })).toBeInTheDocument();
    });

    it('fires onDropStatus when Drop status button is clicked', () => {
        const onDropStatus = vi.fn();
        renderWithProviders(
            <SearchEmptyState
                filters={{ ...EMPTY_FILTERS, status: 'in_progress' }}
                queryText={null}
                onDropStatus={onDropStatus}
                onDropProject={vi.fn()}
                onCreateTask={vi.fn()}
            />
        );
        fireEvent.click(screen.getByRole('button', { name: /Drop the Status/ }));
        expect(onDropStatus).toHaveBeenCalledOnce();
    });

    it('fires onDropProject when Try Different Project button is clicked', () => {
        const onDropProject = vi.fn();
        renderWithProviders(
            <SearchEmptyState
                filters={{ ...EMPTY_FILTERS, projectIds: ['proj-abc'] }}
                queryText={null}
                onDropStatus={vi.fn()}
                onDropProject={onDropProject}
                onCreateTask={vi.fn()}
            />
        );
        fireEvent.click(screen.getByRole('button', { name: /Different Project/ }));
        expect(onDropProject).toHaveBeenCalledOnce();
    });

    it.each(['sub_task', 'prompt'] as const)('hides Create a Task when Type is %s', (type) => {
        renderWithProviders(
            <SearchEmptyState
                filters={{ ...EMPTY_FILTERS, types: [type] }}
                queryText={null}
                onDropStatus={vi.fn()}
                onDropProject={vi.fn()}
                onCreateTask={vi.fn()}
            />
        );
        expect(screen.queryByRole('button', { name: /Create a/ })).toBeNull();
    });

    it('supplemental is undefined (falsy) when queryText is null (L47 false branch)', () => {
        // queryText=null → supplemental=undefined → no code block rendered
        renderWithProviders(
            <SearchEmptyState
                filters={EMPTY_FILTERS}
                queryText={null}
                onDropStatus={vi.fn()}
                onDropProject={vi.fn()}
                onCreateTask={vi.fn()}
            />
        );
        // The queryText code block should NOT be present
        expect(screen.queryByRole('code')).toBeNull();
    });
});
