// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// What each deletable thing is called in the delete menu and its confirm modal.

export type DeletableEntityKind = 'task' | 'sub_task' | 'scratch_pad';

interface DeletableEntityLabel {
    singular: string;
    lower: string;
    // Sentence fragment placed after `<Singular> <strong>{title}</strong>`.
    // Issue-tracker entities have nested sub-items + run history; scratch
    // tiles do not — the copy diverges here.
    describeImpact: string;
}

export const ENTITY_LABELS: Record<DeletableEntityKind, DeletableEntityLabel> = {
    task: {
        singular: 'Task',
        lower: 'task',
        describeImpact:
            'and every sub-task, comment, and run history will be removed permanently, with the local worktrees and branches its runs left — unpushed work included. This cannot be undone.',
    },
    sub_task: {
        singular: 'Sub-task',
        lower: 'sub-task',
        describeImpact:
            'and its comments and run history will be removed permanently. This cannot be undone.',
    },
    scratch_pad: {
        singular: 'Scratch tile',
        lower: 'scratch tile',
        describeImpact: 'will be removed permanently. This cannot be undone.',
    },
};
