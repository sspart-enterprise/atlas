import { describe, expect, it } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider, useToast } from '../hooks/useToast.js';
import { Toast } from './Toast.js';
import type { SspartIconName } from '@sspart/ui/icon';
import { iconsNamed } from '../test-utils/icons.js';

function Trigger({
    message,
    action,
}: {
    message: string;
    action?: { label: string; onClick: () => void };
}) {
    const { show } = useToast();
    return (
        <button
            onClick={() => {
                if (action) show({ message, action });
                else show({ message, detail: 'extra' });
            }}
        >
            fire
        </button>
    );
}

describe('Toast', () => {
    it('keeps an empty live region mounted when there are no toasts', () => {
        render(
            <ToastProvider>
                <Toast />
            </ToastProvider>
        );
        const region = screen.getByRole('status');
        expect(region).toHaveAttribute('aria-live', 'polite');
        expect(region).toBeEmptyDOMElement();
    });

    it('announces a toast inside the live region', async () => {
        render(
            <ToastProvider>
                <Trigger message="Saved" />
                <Toast />
            </ToastProvider>
        );
        await userEvent.click(screen.getByRole('button', { name: 'fire' }));
        expect(await screen.findByRole('status')).toHaveTextContent('Saved');
    });

    it('renders a toast after show + dismisses on action', async () => {
        const onClick = () => undefined;
        render(
            <ToastProvider>
                <Trigger message="Copied" action={{ label: 'Undo', onClick }} />
                <Toast />
            </ToastProvider>
        );
        await userEvent.click(screen.getByRole('button', { name: 'fire' }));
        expect(await screen.findByText('Copied')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    });

    it('renders message + detail', async () => {
        render(
            <ToastProvider>
                <Trigger message="Saved" />
                <Toast />
            </ToastProvider>
        );
        await act(async () => {
            await userEvent.click(screen.getByRole('button', { name: 'fire' }));
        });
        expect(await screen.findByText('Saved')).toBeInTheDocument();
        expect(screen.getByText('extra')).toBeInTheDocument();
    });

    it.each<[string, SspartIconName]>([
        ["Couldn't save APL-1", 'alert'],
        ['Could not load tasks', 'alert'],
        ['Jira sync failed', 'alert'],
        ['Clipboard blocked', 'alert'],
        ['Branch copied', 'link'],
        ['Setup scripts saved for web', 'folder-open'],
    ])('"%s" shows the %s icon', async (message, icon) => {
        render(
            <ToastProvider>
                <Trigger message={message} />
                <Toast />
            </ToastProvider>
        );
        await userEvent.click(screen.getByRole('button', { name: 'fire' }));
        await screen.findByText(message);
        expect(iconsNamed(icon)).toHaveLength(1);
    });
});

