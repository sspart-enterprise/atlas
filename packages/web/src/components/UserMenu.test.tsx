import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { UserMenu } from './UserMenu.js';

const BASE = 'http://localhost:3000/api';

function renderMenu(org_role: 'admin' | 'member' = 'admin') {
    server.use(
        http.get(`${BASE}/auth/me`, () =>
            HttpResponse.json(makeUser({ display_name: 'Ada Lovelace', org_role }))
        )
    );
    return renderWithProviders(
        <Routes>
            <Route path="/" element={<UserMenu />} />
            <Route path="/login" element={<div>login page</div>} />
            <Route path="/settings" element={<div>settings page</div>} />
            <Route path="/admin/license" element={<div>license page</div>} />
        </Routes>,
        { initialEntries: ['/'] }
    );
}

describe('UserMenu', () => {
    it('shows the signed-in user', async () => {
        renderMenu();
        expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
        expect(screen.getByText('Admin')).toBeInTheDocument();
    });

    it('signs out and lands on /login', async () => {
        let loggedOut = false;
        server.use(
            http.post(`${BASE}/auth/logout`, () => {
                loggedOut = true;
                return new HttpResponse(null, { status: 204 });
            })
        );
        renderMenu();
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: /Ada Lovelace/ }));
        await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
        expect(await screen.findByText('login page')).toBeInTheDocument();
        expect(loggedOut).toBe(true);
    });

    it('opens Preferences in Settings', async () => {
        renderMenu();
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: /Ada Lovelace/ }));
        await user.click(screen.getByRole('menuitem', { name: 'Preferences' }));
        expect(await screen.findByText('settings page')).toBeInTheDocument();
    });

    it('offers License to org admins only', async () => {
        renderMenu();
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: /Ada Lovelace/ }));
        await user.click(screen.getByRole('menuitem', { name: 'License' }));
        expect(await screen.findByText('license page')).toBeInTheDocument();
    });

    it('hides License from members', async () => {
        renderMenu('member');
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: /Ada Lovelace/ }));
        expect(screen.getByRole('menuitem', { name: 'Preferences' })).toBeInTheDocument();
        expect(screen.queryByRole('menuitem', { name: 'License' })).toBeNull();
    });
});
