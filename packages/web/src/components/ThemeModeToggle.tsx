// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { SspartSegmented } from '@sspart/ui/inputs';
import { useSspartMode, type ModePreference } from '@sspart/ui/theme';

const OPTIONS: ReadonlyArray<{ value: ModePreference; label: string }> = [
    { value: 'system', label: 'System' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
];

export function ThemeModeToggle() {
    const { preference, setPreference } = useSspartMode();
    return <SspartSegmented label="Theme" options={OPTIONS} value={preference} onChange={setPreference} />;
}
