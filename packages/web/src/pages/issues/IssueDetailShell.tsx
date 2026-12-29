// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import type { IssueType } from '@atlas/shared';
import { CopyLinkButton } from '../../components/CopyLinkButton.js';
import { EditableTitle } from '../../components/EditableTitle.js';
import { KindIcon } from '../../components/KindIcon.js';
import { Breadcrumb } from '../../components/Breadcrumb.js';
import { PAGE_TITLE_SX } from '../../components/PageHeader.js';
import { SspartSkeleton } from '@sspart/ui/loading';
import { SspartText } from '@sspart/ui/layout';

export function IssueDetailLoading({ withBreadcrumb = false }: { withBreadcrumb?: boolean }) {
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            {withBreadcrumb && <Box
                sx={{
                    mb: 1.5
                }}>
                <SspartSkeleton width={200} height={20} />
            </Box>}
            <Box
                sx={{
                    mb: 2
                }}>
                <SspartSkeleton variant='rect' height={120} />
            </Box>
            <SspartSkeleton variant='rect' height={400} />
        </Box>
    );
}

interface BreadcrumbStep {
    label: string;
    href?: string | undefined;
    mono?: boolean | undefined;
}

interface Props {
    breadcrumbs: BreadcrumbStep[];
    title: string;
    /** Omit for a read-only title (viewers). */
    onTitleSave?: ((next: string) => Promise<unknown> | unknown) | undefined;
    titleSaving?: boolean | undefined;
    /** The work-item type. Drives the kind icon shown beside the last
     *  breadcrumb crumb (which holds the item number). */
    issueType: IssueType;
    /** Optional action buttons rendered to the right of the title row.
     *  Most pages leave this empty now that the meta strip is gone. */
    actions?: ReactNode | undefined;
    /** Inline element rendered immediately after the editable title — the
     *  Jira-style `+` menu lives here so callers can pass a type-aware
     *  `<AddRelatedMenu options={…} />` without each page re-implementing
     *  the layout. */
    headerExtras?: ReactNode | undefined;
    rightRail: ReactNode;
    children: ReactNode;
}

export function IssueDetailShell({
    breadcrumbs,
    title,
    onTitleSave,
    titleSaving = false,
    issueType,
    actions,
    headerExtras,
    rightRail,
    children,
}: Props) {
    const lastIndex = breadcrumbs.length - 1;

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <Breadcrumb
                items={breadcrumbs.map((step, i) => ({
                    label: step.label,
                    ...(step.href ? { href: step.href } : {}),
                    mono: !!step.mono,
                    ...(i === lastIndex && { icon: <KindIcon kind={issueType} size={14} /> }),
                }))}
                after={<CopyLinkButton />}
            />

            {/* Header row: editable title + optional 3-dots actions menu.
             *  The kind label no longer appears as a text chip — it's the
             *  icon up in the breadcrumb. */}
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 2,
                    mb: headerExtras ? 1.5 : 3,
                    flexWrap: 'wrap',
                }}
            >
                <Box
                    sx={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1,
                        minWidth: 0,
                        flex: 1,
                    }}
                >
                    {onTitleSave ? (
                        <EditableTitle value={title} onSave={onTitleSave} saving={titleSaving} />
                    ) : (
                        <SspartText
                            as='h1'
                            sx={{
                                ...PAGE_TITLE_SX,
                                minWidth: 0,
                                overflowWrap: 'anywhere'
                            }}
                        >
                            {title}
                        </SspartText>
                    )}
                </Box>
                {actions ? (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0 }}>
                        {actions}
                    </Box>
                ) : null}
            </Box>

            {/* `+` add-menu row — sits below the title row so the title +
             *  3-dots actions group reads cleanly on its own line. Only
             *  rendered when the consumer supplies headerExtras. */}
            {headerExtras ? <Box sx={{ mb: 3 }}>{headerExtras}</Box> : null}

            {/* Body: 2-column grid (rail stacks below content on mobile) */}
            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) 360px' },
                    gap: { xs: 2, md: 3 },
                    alignItems: 'flex-start',
                }}
            >
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>{children}</Box>
                <Box
                    sx={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                        position: 'sticky',
                        top: 24,
                    }}
                >
                    {rightRail}
                </Box>
            </Box>
        </Box>
    );
}
