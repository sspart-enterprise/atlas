// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { AgentCategory } from '@atlas/shared';
import type { LabelColorKey } from '../../theme/tokens.js';

// One hue per agent category, shared by the Today timeline and the agent
// roster so a category reads as the same colour everywhere on the page.
export const CATEGORIES: ReadonlyArray<{
    key: AgentCategory;
    label: string;
    color: LabelColorKey;
}> = [
    { key: 'software-dev', label: 'Software dev', color: 'emerald' },
    { key: 'marketing', label: 'Marketing', color: 'rose' },
    { key: 'content', label: 'Content', color: 'indigo' },
    { key: 'design', label: 'Design', color: 'violet' },
];
