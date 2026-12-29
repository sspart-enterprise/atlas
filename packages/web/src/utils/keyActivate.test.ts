// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import type { KeyboardEvent } from 'react';
import { keyActivate } from './keyActivate.js';

function press(props: ReturnType<typeof keyActivate>, key: string, onChild = false) {
    const target = {};
    const e = { key, target, currentTarget: onChild ? {} : target, preventDefault: vi.fn() };
    (props as { onKeyDown: (e: KeyboardEvent) => void }).onKeyDown(e as unknown as KeyboardEvent);
    return e;
}

describe('keyActivate (W11 Task 15)', () => {
    it('returns nothing without a handler', () => {
        expect(keyActivate(undefined)).toEqual({});
    });

    it('a button gets a role and a tab stop; Enter and Space activate it', () => {
        const fn = vi.fn();
        const props = keyActivate(fn);
        expect(props).toMatchObject({ role: 'button', tabIndex: 0 });
        expect(press(props, 'Enter').preventDefault).toHaveBeenCalled();
        press(props, ' ');
        expect(fn).toHaveBeenCalledTimes(2);
        press(props, 'a');
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it('a link activates on Enter only', () => {
        const fn = vi.fn();
        const props = keyActivate(fn, 'link');
        expect(props).toMatchObject({ role: 'link' });
        press(props, ' ');
        expect(fn).not.toHaveBeenCalled();
        press(props, 'Enter');
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it('a key pressed on a child control is ignored', () => {
        const fn = vi.fn();
        const e = press(keyActivate(fn), 'Enter', true);
        expect(fn).not.toHaveBeenCalled();
        expect(e.preventDefault).not.toHaveBeenCalled();
    });
});
