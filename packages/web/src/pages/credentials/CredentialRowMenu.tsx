// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { SspartRowMenu } from '@sspart/ui/overlays';


interface Props {
    onEdit: () => void;
    onDelete: () => void;
}

export function CredentialRowMenu({ onEdit, onDelete }: Props) {
    return (
        <SspartRowMenu
            label="Credential actions"
            items={[
                { label: 'Edit', icon: 'edit', onClick: onEdit },
                {
                    label: 'Delete credential…',
                    icon: 'trash',
                    onClick: onDelete,
                    tone: 'error',
                    divider: true,
                },
            ]}
        />
    );
}
