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
