import { Suspense, useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ContentCopyRounded from '@mui/icons-material/ContentCopyRounded';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import DownloadRounded from '@mui/icons-material/DownloadRounded';
import { lazyNamed } from '../utils/lazyNamed.js';
import { ENTITY_LABELS, type DeletableEntityKind } from './deleteLabels.js';
import { RowActionMenu } from './RowActionMenu.js';

// The Task / Sub-task kebab. Its confirm modal loads when Delete is chosen,
// keeping it off the detail pages' first visit.
const ConfirmDeleteModal = lazyNamed(() => import('./ConfirmDeleteModal.js'), 'ConfirmDeleteModal');

interface IssueDeleteActionProps {
    entityKind: DeletableEntityKind;
    entityTitle: string;
    /** Awaited on confirm. Should call the matching `api.<entity>.delete(id)`. Omitted: no Delete item. */
    onDelete?: () => Promise<void>;
    /** Where to navigate after a successful delete. Falls back to history -1. */
    redirectTo?: string;
    /** Optional Clone menu item. When supplied, the kebab menu renders
     *  **Clone item** above a divider, then Delete. */
    onClone?: () => void;
    /** Optional **Export transcripts** item, first in the menu. */
    onExport?: () => void;
}

export function IssueDeleteAction({
    entityKind,
    entityTitle,
    onDelete,
    redirectTo,
    onClone,
    onExport,
}: IssueDeleteActionProps) {
    const [open, setOpen] = useState(false);
    const navigate = useNavigate();
    const labels = ENTITY_LABELS[entityKind];

    const handleConfirm = useCallback(async () => {
        await onDelete?.();
        if (redirectTo) navigate(redirectTo);
        else navigate(-1);
    }, [onDelete, redirectTo, navigate]);

    return (
        <>
            <RowActionMenu
                ariaLabel={`${labels.singular} actions`}
                items={[
                    onExport
                        ? {
                              label: 'Export transcripts',
                              icon: <DownloadRounded fontSize="small" />,
                              onClick: onExport,
                          }
                        : false,
                    onClone
                        ? {
                              label: 'Clone item…',
                              icon: <ContentCopyRounded fontSize="small" />,
                              onClick: onClone,
                          }
                        : false,
                    onDelete
                        ? {
                              label: `Delete this ${labels.lower}…`,
                              icon: <DeleteOutlineRounded fontSize="small" />,
                              onClick: () => setOpen(true),
                              danger: true,
                              dividerAbove: Boolean(onClone || onExport),
                          }
                        : false,
                ]}
            />
            {open && (
                <Suspense fallback={null}>
                    <ConfirmDeleteModal
                    open={open}
                    entityKind={entityKind}
                    entityTitle={entityTitle}
                    onConfirm={handleConfirm}
                    onClose={() => setOpen(false)}
                    />
                </Suspense>
            )}
        </>
    );
}
