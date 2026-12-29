// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { RunnerLabelsSchema } from '@atlas/shared';

/** Split on commas and whitespace, lowercase, drop empties and repeats, keep order. */
export function parseRunnerLabels(text: string): string[] {
    return [...new Set(text.toLowerCase().split(/[\s,]+/).filter(Boolean))];
}

export const formatRunnerLabels = (labels: string[]): string => labels.join(', ');

export const RUNNER_LABELS_HELP = 'Comma-separated, for example: linux, gpu';

export const RUNNER_LABELS_RULE =
    'Up to 10 labels. Each starts with a letter or digit and uses only letters, digits, . _ - (40 characters at most).';

export const runnerLabelsValid = (labels: string[]): boolean => RunnerLabelsSchema.safeParse(labels).success;
