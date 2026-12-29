// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { LiveDot } from './LiveDot.js';

describe('LiveDot', () => {
    it('renders with the default label', () => {
        renderWithProviders(<LiveDot />);
        expect(screen.getByLabelText('In progress')).toBeInTheDocument();
    });

    // aria-label is only allowed on an element with a role (axe
    // aria-prohibited-attr); the dot is an image of a status.
    it('exposes the label as an image role', () => {
        renderWithProviders(<LiveDot />);
        expect(screen.getByRole('img', { name: 'In progress' })).toBeInTheDocument();
    });

    it('honours a custom label', () => {
        renderWithProviders(<LiveDot label="Streaming" size={10} />);
        expect(screen.getByLabelText('Streaming')).toBeInTheDocument();
    });
});
