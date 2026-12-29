// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { ThemeModeToggle } from './ThemeModeToggle.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';

afterEach(() => {
    document.cookie = 'ss_theme=; path=/; max-age=0';
});

const option = (name: string) => screen.getByRole('button', { name });

describe('ThemeModeToggle', () => {
    it('follows the system until a theme is picked', () => {
        renderWithProviders(<ThemeModeToggle />);
        expect(screen.getByRole('group', { name: 'Theme' })).toBeInTheDocument();
        expect(option('System')).toHaveAttribute('aria-pressed', 'true');
    });

    it('applies and remembers the picked theme', () => {
        renderWithProviders(<ThemeModeToggle />);
        fireEvent.click(option('Dark'));
        expect(option('Dark')).toHaveAttribute('aria-pressed', 'true');
        expect(document.documentElement.dataset['theme']).toBe('dark');
        expect(document.cookie).toContain('ss_theme=dark');
        fireEvent.click(option('Light'));
        expect(document.documentElement.dataset['theme']).toBe('light');
    });
});
