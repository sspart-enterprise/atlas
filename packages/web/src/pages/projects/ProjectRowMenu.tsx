// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { SspartRowMenu } from '@sspart/ui/overlays';
import { useProjectRole } from '../../hooks/useTeam.js';

interface Props {
    projectId: string;
    onDelete: () => void;
}

// ADR 0018 — re-clone, reveal and copy-URL all act on ONE repo,
// and a project has 0..N equal repos, so they live on Project Detail's Repos
// tab. "Copy repo URL" used to be here and silently copied repos[0], which is
// wrong for every project with more than one. What is left works project-wide.
export function ProjectRowMenu({ projectId, onDelete }: Props) {
    // Deleting is a project-admin move; others get no menu at all.
    const { canAdmin } = useProjectRole(projectId);
    if (!canAdmin) return null;
    return (
        <SspartRowMenu
            label="Project actions"
            items={[
                {
                    label: 'Delete project…',
                    icon: 'trash',
                    onClick: onDelete,
                    tone: 'error',
                },
            ]}
        />
    );
}
