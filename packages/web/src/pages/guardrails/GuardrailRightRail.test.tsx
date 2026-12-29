// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { GuardrailRightRail } from './GuardrailRightRail.js';

describe('GuardrailRightRail', () => {
    it('renders without crashing', () => {
        const { container } = renderWithProviders(<GuardrailRightRail />);
        expect(container.firstChild).toBeInTheDocument();
    });
});
