// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Hiding the Get started checklist is remembered per browser and per person (controller ruling: no
// stored onboarding state on the server). Storage can throw (private mode, blocked): then the card shows.
const key = (userId: string) => `atlas.getStarted.dismissed.${userId}`;

export function getStartedHidden(userId: string): boolean {
    try {
        return window.localStorage.getItem(key(userId)) === '1';
    } catch {
        return false;
    }
}

export function setGetStartedHidden(userId: string, hidden: boolean): void {
    try {
        if (hidden) window.localStorage.setItem(key(userId), '1');
        else window.localStorage.removeItem(key(userId));
    } catch {
        // Nothing to remember it in; the card simply shows again next visit.
    }
}
