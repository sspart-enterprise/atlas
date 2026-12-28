import { RowActionMenu } from '../../components/RowActionMenu.js';

import { SspartIcon } from '@sspart/ui/icon';

interface Props {
    onEdit: () => void;
    onDelete: () => void;
}

export function CredentialRowMenu({ onEdit, onDelete }: Props) {
    return (
        <RowActionMenu
            ariaLabel="Credential actions"
            items={[
                { label: 'Edit', icon: <SspartIcon name='edit' size={20} />, onClick: onEdit },
                {
                    label: 'Delete credential…',
                    icon: <SspartIcon name='trash' size={20} />,
                    onClick: onDelete,
                    danger: true,
                    dividerAbove: true,
                },
            ]}
        />
    );
}
