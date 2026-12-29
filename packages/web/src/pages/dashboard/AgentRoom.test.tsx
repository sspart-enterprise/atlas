// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../test-setup.js';
import { makeAgent } from '../../test-utils/factories.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import {
    ACTIONS,
    AgentRoom,
    blocked,
    clearPath,
    coffeeQueue,
    hallOf,
    lineUp,
    ring,
    route,
} from './AgentRoom.js';

function runs(list: Array<{ agent_id: string; status: string }>) {
    server.use(http.get('http://localhost:3000/api/run', () => HttpResponse.json(list)));
}

// jsdom has no layout: give the room a size so robots get placed.
function roomSize(w: number, h: number) {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(w);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(h);
}

afterEach(() => vi.restoreAllMocks());

// Where a robot stands: its translate, as the hall styles it.
const transformOf = (el: Element) => getComputedStyle(el).transform;
const at = (s: { x: number; y: number }) => `translate3d(${s.x}px, ${s.y}px, 0)`;

describe('AgentRoom', () => {
    it('draws one robot link per active agent', async () => {
        runs([{ agent_id: 'a2', status: 'in_progress' }]);
        roomSize(600, 300);
        renderWithProviders(
            <AgentRoom
                agents={[
                    makeAgent({ id: 'a1', name: 'Coder', category: 'software-dev' }),
                    makeAgent({ id: 'a2', name: 'Writer', category: 'content' }),
                    makeAgent({ id: 'a3', name: 'Retired', status: 'inactive' }),
                ]}
            />
        );
        expect(screen.getByRole('link', { name: 'Coder' })).toHaveAttribute('href', '/agents/a1');
        expect(await screen.findByRole('link', { name: 'Writer (working)' })).toHaveAttribute(
            'href',
            '/agents/a2'
        );
        expect(screen.queryByRole('link', { name: /Retired/ })).not.toBeInTheDocument();
    });

    it('points to the Marketplace when there are no active agents', () => {
        runs([]);
        renderWithProviders(<AgentRoom agents={[]} />);
        expect(
            screen.getByRole('link', { name: 'Install agents from the Marketplace' })
        ).toHaveAttribute('href', '/agents/marketplace');
        expect(screen.queryByRole('button', { name: 'Fun action' })).not.toBeInTheDocument();
    });

    it('runs a random fun action and never repeats it back to back', async () => {
        runs([]);
        roomSize(600, 300);
        vi.spyOn(Math, 'random').mockReturnValue(0);
        renderWithProviders(
            <AgentRoom
                agents={[makeAgent({ id: 'a1', name: 'A' }), makeAgent({ id: 'a2', name: 'B' })]}
            />
        );
        const button = screen.getByRole('button', { name: 'Fun action' });
        await userEvent.click(button);
        expect(screen.getByRole('status')).toHaveTextContent('Soldiers, rotate your heads!');
        await userEvent.click(button);
        expect(screen.getByRole('status')).toHaveTextContent('Avengers, assemble!');
    });

    it.each(ACTIONS.map((a, i) => [a.caption, i] as const))('runs "%s"', (caption, i) => {
        runs([]);
        roomSize(1000, 480);
        vi.spyOn(Math, 'random').mockReturnValue((i + 0.5) / ACTIONS.length);
        renderWithProviders(
            <AgentRoom
                agents={[makeAgent({ id: 'a1', name: 'A' }), makeAgent({ id: 'a2', name: 'B' })]}
            />
        );
        fireEvent.click(screen.getByRole('button', { name: 'Fun action' }));
        expect(screen.getByRole('status')).toHaveTextContent(caption);
    });

    it.each([
        ['a phone', 300, 360, 8],
        ['a wide screen', 1000, 480, 22],
    ])('on %s (%i×%i px), %i robots perform actions', (_, w, h, performers) => {
        runs([]);
        roomSize(w, h);
        const { container } = renderWithProviders(
            <AgentRoom
                agents={Array.from({ length: 22 }, (_, i) =>
                    makeAgent({ id: `a${i}`, name: `Agent ${i}` })
                )}
            />
        );
        // Robots carry their name as a tooltip; the icon links don't.
        expect(container.querySelectorAll('a[title]')).toHaveLength(22);
        expect(container.querySelectorAll('.bot-perform')).toHaveLength(performers);
    });

    it('does not repeat the last action after it has finished', () => {
        runs([]);
        roomSize(600, 300);
        vi.useFakeTimers();
        vi.spyOn(Math, 'random').mockReturnValue(0);
        renderWithProviders(
            <AgentRoom
                agents={[makeAgent({ id: 'a1', name: 'A' }), makeAgent({ id: 'a2', name: 'B' })]}
            />
        );
        const button = screen.getByRole('button', { name: 'Fun action' });
        fireEvent.click(button);
        act(() => vi.advanceTimersByTime(7000));
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        fireEvent.click(button);
        expect(screen.getByRole('status')).toHaveTextContent('Avengers, assemble!');
        vi.useRealTimers();
    });

    it('says how many agents did not fit in the hall', () => {
        runs([]);
        roomSize(1000, 480);
        const { container } = renderWithProviders(
            <AgentRoom agents={Array.from({ length: 42 }, (_, i) => makeAgent({ id: `a${i}`, name: `Agent ${i}` }))} />
        );
        expect(container.querySelectorAll('a[title]')).toHaveLength(40);
        expect(screen.getByRole('link', { name: '+2 more' })).toHaveAttribute('href', '/agents');
    });

    it('walks round the table to the line-up one leg per transition', () => {
        runs([]);
        roomSize(1000, 480);
        // 0.2 drops both robots behind the table's left end and picks "assemble".
        vi.spyOn(Math, 'random').mockReturnValue(0.2);
        // jsdom has no DOMMatrix; the hall reads a robot's drawn spot through one.
        class TranslateMatrix {
            m41: number;
            m42: number;
            constructor(t: string) {
                const [x, y] = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(t)!.slice(1).map(Number);
                this.m41 = x!;
                this.m42 = y!;
            }
        }
        Object.assign(globalThis, { DOMMatrix: TranslateMatrix });
        onTestFinished(() => {
            Reflect.deleteProperty(globalThis, 'DOMMatrix');
        });
        renderWithProviders(
            <AgentRoom agents={[makeAgent({ id: 'a1', name: 'A' }), makeAgent({ id: 'a2', name: 'B' })]} />
        );
        const a = screen.getByRole('link', { name: 'A' });
        const start = transformOf(a);
        fireEvent.click(screen.getByRole('button', { name: 'Fun action' }));
        expect(screen.getByRole('status')).toHaveTextContent('Avengers, assemble!');
        const [goal] = lineUp(2, hallOf(1000, 480));
        const firstLeg = transformOf(a);
        expect(firstLeg).not.toBe(start);
        expect(firstLeg).not.toBe(at(goal!));
        // The body's own transitions bubble up: they don't end the leg.
        fireEvent.transitionEnd(a.firstElementChild as Element);
        expect(transformOf(a)).toBe(firstLeg);
        fireEvent.transitionEnd(a);
        expect(transformOf(a)).toBe(at(goal!));
        // Last leg done: it stands still.
        fireEvent.transitionEnd(a);
        expect(transformOf(a)).toBe(at(goal!));
    });

    it('stands in a line, still, under reduced motion', () => {
        runs([]);
        roomSize(1000, 480);
        const media = (reduce: boolean) => (query: string) =>
            ({
                matches: reduce && query.includes('prefers-reduced-motion'),
                media: query,
                onchange: null,
                addListener: vi.fn(),
                removeListener: vi.fn(),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                dispatchEvent: vi.fn(),
            }) as unknown as MediaQueryList;
        vi.mocked(window.matchMedia).mockImplementation(media(true));
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        try {
            renderWithProviders(
                <AgentRoom agents={[makeAgent({ id: 'a1', name: 'A' }), makeAgent({ id: 'a2', name: 'B' })]} />
            );
            const line = lineUp(2, hallOf(1000, 480)).map(at);
            const robots = () => ['A', 'B'].map((name) => transformOf(screen.getByRole('link', { name })));
            expect(robots()).toEqual(line);
            act(() => vi.advanceTimersByTime(10_000));
            expect(robots()).toEqual(line);
        } finally {
            vi.useRealTimers();
            vi.mocked(window.matchMedia).mockImplementation(media(false));
        }
    });

    it('wanders on each tick, and pauses off-screen or in a hidden tab', () => {
        runs([]);
        roomSize(1000, 480);
        let seen: ((entries: Array<{ isIntersecting: boolean }>) => void) | undefined;
        class WatchingObserver {
            constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
                seen = cb;
            }
            observe() {}
            disconnect() {}
        }
        const realIO = globalThis.IntersectionObserver;
        globalThis.IntersectionObserver = WatchingObserver as unknown as typeof IntersectionObserver;
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        try {
            const { container } = renderWithProviders(
                <AgentRoom
                    agents={[
                        makeAgent({ id: 'a1', name: 'A' }),
                        // A category the hall has no colour for wears the neutral badge.
                        makeAgent({ id: 'a2', name: 'B', category: 'mystery' as never }),
                    ]}
                />
            );
            const robots = () => ['A', 'B'].map((name) => transformOf(screen.getByRole('link', { name })));
            const room = () => container.querySelector('[data-paused]');
            const before = robots();
            act(() => vi.advanceTimersByTime(2500));
            const moved = robots();
            expect(moved).not.toEqual(before);

            // Scrolled out of view: paused, and nobody moves.
            act(() => seen!([{ isIntersecting: false }]));
            expect(room()).not.toBeNull();
            act(() => vi.advanceTimersByTime(10_000));
            expect(robots()).toEqual(moved);

            // Back in view (an entry-less callback counts as visible).
            act(() => seen!([]));
            expect(room()).toBeNull();

            // A hidden tab pauses too.
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
            act(() => {
                document.dispatchEvent(new Event('visibilitychange'));
            });
            expect(room()).not.toBeNull();
        } finally {
            Reflect.deleteProperty(document, 'visibilityState');
            globalThis.IntersectionObserver = realIO;
            vi.useRealTimers();
        }
    });

    it('on a phone mid-action, still marks only the performers', () => {
        runs([]);
        roomSize(300, 360);
        vi.spyOn(Math, 'random').mockReturnValue(0.2);
        const { container } = renderWithProviders(
            <AgentRoom agents={Array.from({ length: 22 }, (_, i) => makeAgent({ id: `a${i}`, name: `Agent ${i}` }))} />
        );
        fireEvent.click(screen.getByRole('button', { name: 'Fun action' }));
        expect(screen.getByRole('status')).toHaveTextContent('Avengers, assemble!');
        expect(container.querySelectorAll('.bot-perform')).toHaveLength(8);
    });
});

describe('hall layout', () => {
    it('lines up in the open floor, never in the furniture', () => {
        for (const [w, h, n] of [
            [1000, 480, 22],
            [1000, 480, 40],
            [300, 360, 22],
        ] as const) {
            const hall = hallOf(w, h);
            for (const s of lineUp(n, hall)) expect(blocked(hall, s.x, s.y)).toBe(false);
        }
    });

    it('walks around the table instead of through it', () => {
        const hall = hallOf(1000, 480);
        const t = hall.furniture.find((f) => f.key === 'table')!.rect;
        const y = t.y + t.h / 2 - hall.bh * 0.9;
        const from = { x: t.x - hall.bw * 1.5, y, left: false, ms: 3000 };
        const to = { x: t.x + t.w + hall.bw * 0.5, y, left: false, ms: 3000 };
        expect(clearPath(hall, from, to)).toBe(false);
        // Follow the legs: each one clear, all of them taking the walk's time.
        let at = from;
        let leg = route(hall, from, to);
        let ms = 0;
        let legs = 0;
        while (leg) {
            expect(clearPath(hall, at, leg)).toBe(true);
            ms += leg.ms;
            legs++;
            at = leg;
            leg = leg.then ?? null;
        }
        expect(legs).toBeGreaterThan(1);
        expect(at).toMatchObject({ x: to.x, y: to.y });
        expect(ms).toBeCloseTo(3000);
    });

    it('never lets a robot stand behind the bookshelf', () => {
        const hall = hallOf(1000, 480);
        const shelf = hall.furniture.find((f) => f.key === 'shelf')!.rect;
        // Feet level with the shelf, just left of it: only its arm overlaps.
        const y = shelf.y + shelf.h - 4 - hall.bh;
        expect(blocked(hall, shelf.x - hall.bw * 0.8, y)).toBe(true);
        // Clear of its edge, or standing in front of it, is fine.
        expect(blocked(hall, shelf.x - hall.bw - 2, y)).toBe(false);
        expect(blocked(hall, shelf.x, shelf.y + shelf.h + hall.bh * 0.25 - hall.bh)).toBe(false);
    });

    it('crowds the coffee counter without anyone in or behind the furniture', () => {
        for (const [w, h] of [
            [1000, 480],
            [300, 360],
        ] as const) {
            const hall = hallOf(w, h);
            for (const s of coffeeQueue(30, hall)) expect(blocked(hall, s.x, s.y)).toBe(false);
        }
    });

    it('finds a clear way between any two free spots, phone to desktop', () => {
        for (const [w, h] of [
            [302, 360],
            [700, 480],
            [1000, 480],
        ] as const) {
            const hall = hallOf(w, h);
            const free = () => {
                for (;;) {
                    const x = Math.random() * (w - hall.bw);
                    const y = hall.top + Math.random() * (h - hall.bh - hall.top);
                    if (!blocked(hall, x, y)) return { x, y, left: false, ms: 1000 };
                }
            };
            for (let i = 0; i < 300; i++) {
                const from = free();
                const to = free();
                let at = from;
                let leg = route(hall, from, to);
                expect(leg).not.toBeNull();
                while (leg) {
                    expect(clearPath(hall, at, leg)).toBe(true);
                    at = leg;
                    leg = leg.then ?? null;
                }
                expect(at).toMatchObject({ x: to.x, y: to.y });
            }
        }
    });

    it('rings the table without anyone standing in it', () => {
        for (const [w, h] of [
            [1000, 480],
            [300, 360],
        ] as const) {
            const hall = hallOf(w, h);
            for (const s of ring(22, hall)) expect(blocked(hall, s.x, s.y)).toBe(false);
        }
    });

    it('centres one line-up row and wraps when the hall is narrow', () => {
        const wide = hallOf(1000, 480);
        const one = lineUp(2, wide);
        expect(one[0]!.y).toBe(one[1]!.y);
        expect(one[0]!.x).toBe((1000 - 56 - 56) / 2);
        const narrow = hallOf(100, 480);
        expect(new Set(lineUp(5, narrow).map((s) => s.y)).size).toBeGreaterThan(1);
    });

    it('fits a crowd in a phone-sized hall, on the floor', () => {
        const hall = hallOf(300, 360);
        for (const s of lineUp(40, hall)) {
            expect(s.y).toBeGreaterThanOrEqual(hall.top);
            expect(s.y + hall.bh).toBeLessThanOrEqual(360 + 1);
            expect(s.x).toBeGreaterThanOrEqual(-1);
            expect(s.x + hall.bw).toBeLessThanOrEqual(300 + 1);
        }
    });

    it('keeps robots out of the furniture and rings the table', () => {
        const hall = hallOf(1000, 480);
        // The meeting table sits around the middle of the floor.
        expect(blocked(hall, 500 - hall.bw / 2, 0.66 * 480 - hall.bh)).toBe(true);
        expect(blocked(hall, 260, 0.5 * 480)).toBe(false);
        for (const s of ring(12, hall)) {
            expect(s.x).toBeGreaterThanOrEqual(0);
            expect(s.y).toBeGreaterThanOrEqual(hall.top);
            expect(s.y + hall.bh).toBeLessThanOrEqual(480);
        }
    });

    it('finds no way into the furniture itself', () => {
        const hall = hallOf(1000, 480);
        const t = hall.furniture.find((f) => f.key === 'table')!.rect;
        const y = t.y + t.h / 2 - hall.bh * 0.9;
        const from = { x: t.x - hall.bw * 1.5, y, left: false, ms: 3000 };
        expect(route(hall, from, { x: t.x + t.w / 2 - hall.bw / 2, y, left: false, ms: 3000 })).toBeNull();
    });

    it('stands a lone robot centred, and one per row in a hall too narrow for any', () => {
        const [lone] = lineUp(1, hallOf(1000, 480));
        expect(lone!.x).toBe((1000 - 56) / 2);
        const sliver = hallOf(39, 480);
        const [squeezed] = lineUp(1, sliver);
        expect(squeezed!.y).toBeGreaterThanOrEqual(sliver.top);
        expect(squeezed!.y + sliver.bh).toBeLessThanOrEqual(480);
    });
});

