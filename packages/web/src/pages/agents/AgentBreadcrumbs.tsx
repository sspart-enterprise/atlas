// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Breadcrumb } from '../../components/Breadcrumb.js';

interface Props {
    category: string;
    agentName: string;
}

export function AgentBreadcrumbs({ category, agentName }: Props) {
    return (
        <Breadcrumb
            items={[{ label: 'Agents', href: '/agents' }, { label: category }, { label: agentName }]}
        />
    );
}
