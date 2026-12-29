// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import type { CloneStatus } from '@atlas/shared';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { CloneStatusChip } from './CloneStatusChip.js';

describe('CloneStatusChip', () => {
    it.each([
        ['pending', 'Pending'],
        ['cloning', 'Cloning'],
        ['ready', 'Ready'],
        ['error', 'Error'],
    ])('renders the canonical label for %s', (status, label) => {
        renderWithProviders(<CloneStatusChip status={status as CloneStatus} />);
        expect(screen.getByLabelText(label)).toBeInTheDocument();
    });

    it('gives ready and cloning different colours', () => {
        const { unmount } = renderWithProviders(<CloneStatusChip status="ready" />);
        const ready = getComputedStyle(screen.getByLabelText('Ready')).color;
        unmount();

        renderWithProviders(<CloneStatusChip status="cloning" />);
        const cloning = getComputedStyle(screen.getByLabelText('Cloning')).color;

        expect(ready).not.toBe(cloning);
    });

    // The plain success colour on its own pale fill fails AA.
    it('writes ready in the dark success tone, which passes AA on its fill', () => {
        renderWithProviders(<CloneStatusChip status="ready" />);
        expect(getComputedStyle(screen.getByLabelText('Ready')).color).toMatch(/^var\(--ss-success-text\)$/);
    });

    it('falls back to Pending for a status this build does not know', () => {
        // A newer server can send a clone state an older tab has no entry for.
        renderWithProviders(<CloneStatusChip status={'archived' as CloneStatus} />);
        expect(screen.getByLabelText('Pending')).toBeInTheDocument();
    });

    it('is a little larger at md size', () => {
        renderWithProviders(<CloneStatusChip status="ready" size="md" />);
        expect(getComputedStyle(screen.getByLabelText('Ready')).height).toBe('22px');
    });
});
