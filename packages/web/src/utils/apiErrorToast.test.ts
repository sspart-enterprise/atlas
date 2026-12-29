// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { AtlasApiError } from '../api/api.js';
import { hintOf, toastFromError } from './apiErrorToast.js';

const HINT = {
    kind: 'runner_offline' as const,
    message: 'Your runner alice-laptop is offline',
    fix: 'Start it.',
    command: 'atlas-runner start',
    link: { label: 'My runners', href: '/runners' },
};

const err = (details: unknown) => new AtlasApiError('No runner', 'conflict', 409, details);

describe('hintOf', () => {
    it('reads details.hint only from an AtlasApiError that carries one', () => {
        expect(hintOf(err({ hint: HINT }))).toEqual(HINT);
        expect(hintOf(err(undefined))).toBeNull();
        expect(hintOf(err('text'))).toBeNull();
        expect(hintOf(err({ hint: null }))).toBeNull();
        expect(hintOf(err({ hint: { message: 'no fix' } }))).toBeNull();
        expect(hintOf(new Error('plain'))).toBeNull();
        expect(hintOf({ details: { hint: HINT } })).toBeNull();
    });
});

describe('toastFromError', () => {
    it('a hinted 409: the hint message, the fix plus the command, and the link as the action', () => {
        const navigate = vi.fn();
        const t = toastFromError(err({ hint: HINT }), navigate);
        expect(t).toMatchObject({ message: HINT.message, detail: 'Start it. Run: atlas-runner start' });
        expect(t.action?.label).toBe('My runners');
        t.action!.onClick();
        expect(navigate).toHaveBeenCalledWith('/runners');
    });

    it('a hint without command or link: the fix alone and no action', () => {
        const t = toastFromError(err({ hint: { ...HINT, command: null, link: null } }), vi.fn());
        expect(t).toEqual({ tone: 'error', message: HINT.message, detail: 'Start it.' });
    });

    it('an unhinted error gives the title and the error message', () => {
        expect(toastFromError(new Error('boom'), vi.fn(), 'Could not start')).toEqual({ tone: 'error', message: 'Could not start', detail: 'boom' });
        expect(toastFromError(err(undefined), vi.fn())).toEqual({ tone: 'error', message: 'Something went wrong', detail: 'No runner' });
    });

    it('a non-Error value is stringified', () => {
        expect(toastFromError('nope', vi.fn())).toEqual({ tone: 'error', message: 'Something went wrong', detail: 'nope' });
    });
});
