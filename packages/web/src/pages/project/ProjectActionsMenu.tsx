// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { SspartRowMenu } from '@sspart/ui/overlays';

interface Props {
    onRename: () => void;
    onEditGuardrails: () => void;
    onManageSecrets: () => void;
    onDelete: () => void;
    // Theme 09b — AI-Readiness Agent trigger. Optional so consumers
    // that don't wire it (e.g., a future read-only project view)
    // don't have to bother; menu item hidden when absent.
    onGenerateAiScaffold?: () => void;
    /** When false, the AI-Readiness item shows as disabled and says why
     *  (no cloned repo yet). */
    aiScaffoldEnabled?: boolean;
}

export function ProjectActionsMenu({
    onRename,
    onEditGuardrails,
    onManageSecrets,
    onDelete,
    onGenerateAiScaffold,
    aiScaffoldEnabled = true,
}: Props) {
    return (
        <SspartRowMenu
            label="Project actions"
            items={[
                { label: 'Rename project…', icon: 'edit', onClick: onRename },
                { label: 'Edit guard-rails', icon: 'shield', onClick: onEditGuardrails },
                { label: 'Manage Secrets', icon: 'key', onClick: onManageSecrets, divider: true },
                ...(onGenerateAiScaffold
                    ? [
                          {
                              label: 'Generate AI scaffold…',
                              icon: 'rocket' as const,
                              onClick: onGenerateAiScaffold,
                              disabled: !aiScaffoldEnabled,
                              // A disabled item gets no pointer events, so a tooltip could never explain it.
                              ...(aiScaffoldEnabled ? {} : { description: 'Needs a cloned repo first' }),
                          },
                      ]
                    : []),
                { label: 'Delete project…', icon: 'trash', tone: 'error', onClick: onDelete, divider: true },
            ]}
        />
    );
}
