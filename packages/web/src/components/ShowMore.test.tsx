// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { ShowMoreButton, usePaged } from './ShowMore.js';

function List({ count }: { count: number }) {
    const paged = usePaged(Array.from({ length: count }, (_, i) => i));
    return (
        <>
            <p>{paged.visible.length} shown</p>
            <ShowMoreButton remaining={paged.remaining} onMore={paged.more} />
        </>
    );
}

it('shows 50 rows, then a page more at a time until none are left', async () => {
    renderWithProviders(<List count={120} />);
    expect(screen.getByText('50 shown')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show 50 more of 70' }));
    expect(screen.getByText('100 shown')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show 20 more of 20' }));
    expect(screen.getByText('120 shown')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
