// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, it, vi } from 'vitest';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { PriorityPickerPopover } from './PriorityPickerPopover.js';

describe('PriorityPickerPopover', () => {
    it('mounts in closed state', () => {
        renderWithProviders(
            <PriorityPickerPopover
                anchorEl={null}
                open={false}
                onClose={vi.fn()}
                current="normal"
                onPick={vi.fn()}
            />
        );
    });
});
