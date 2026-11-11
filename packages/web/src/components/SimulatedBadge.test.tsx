import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { SimulatedBadge } from './SimulatedBadge.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';

describe('SimulatedBadge', () => {
    it('renders with the default (md) size', () => {
        renderWithProviders(<SimulatedBadge />);
        expect(screen.getByRole('img', { name: /simulated/i })).toBeInTheDocument();
        expect(screen.getByText(/simulated/i)).toBeInTheDocument();
    });

    it('renders with size=sm', () => {
        renderWithProviders(<SimulatedBadge size="sm" />);
        expect(screen.getByRole('img', { name: /simulated/i })).toBeInTheDocument();
    });

    it('renders with size=md', () => {
        renderWithProviders(<SimulatedBadge size="md" />);
        expect(screen.getByRole('img', { name: /simulated/i })).toBeInTheDocument();
    });

    it('reads Trial in trial mode and Simulated otherwise', () => {
        const { rerender } = renderWithProviders(<SimulatedBadge trial />);
        expect(screen.getByRole('img', { name: 'Trial mode' })).toHaveTextContent('Trial');
        rerender(<SimulatedBadge />);
        expect(screen.getByRole('img', { name: 'Simulated mode' })).toHaveTextContent('Simulated');
    });
});
