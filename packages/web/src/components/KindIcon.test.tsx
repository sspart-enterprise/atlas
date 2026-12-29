// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { KindIcon } from './KindIcon.js';

describe('KindIcon', () => {
    it.each([
        ['task', 'Task'],
        ['sub_task', 'Sub-task'],
    ] as const)('renders the %s label', (kind, label) => {
        renderWithProviders(<KindIcon kind={kind} />);
        expect(screen.getByLabelText(label)).toBeInTheDocument();
    });
});
