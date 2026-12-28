import { createContext, useContext, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { Breadcrumb, type BreadcrumbItem } from './Breadcrumb.js';
import { PageTitleIcon } from './PageTitleIcon.js';

/** The page title's type — shared with detail pages that lay out their own header. */
export const PAGE_TITLE_SX = {
    fontFamily: font.display,
    fontSize: { xs: '1.3125rem', md: '1.625rem' },
    fontWeight: 600,
    lineHeight: 1.2,
    color: COLOR.text.primary,
} as const;

/** A section page inside a tabbed hub (Admin): its header is one size down, under the hub's own. */
export const SectionHeaderContext = createContext(false);

/** The tab row under a tabbed page's header (Preferences, Admin). */
export const PAGE_TABS_SX = {
    minHeight: 44,
    '& .MuiTabs-indicator': { backgroundColor: COLOR.brand.fill, height: 2 },
    '& .MuiTab-root': {
        minHeight: 44,
        fontSize: 13,
        textTransform: 'none',
        fontWeight: 500,
        color: COLOR.text.secondary,
        gap: 0.75,
        '&.Mui-selected': { color: COLOR.text.primary, fontWeight: 600 },
    },
    '& .MuiTab-icon': { mb: '0 !important', mr: 0.5 },
} as const;

/** The line under a page title. */
const PAGE_SUBTITLE_SX = {
    mt: 0.75,
    fontSize: 13,
    lineHeight: 1.5,
    color: COLOR.text.secondary,
} as const;

interface PageHeaderProps {
    /** The page's sidenav glyph (Material Symbols name). */
    icon?: string;
    title: ReactNode;
    subtitle?: ReactNode;
    /** Only on pages with a parent (sub-pages, detail pages). */
    breadcrumbs?: BreadcrumbItem[];
    /** Buttons and toggles, right-aligned on the title's line. */
    actions?: ReactNode;
    /** Phones get these actions elsewhere (a FAB, the mobile app bar). */
    hideActionsOnMobile?: boolean;
}

/**
 * The top of every list and settings page: breadcrumb (when the page has a
 * parent), icon + title, one subtitle line, actions on the right. One size,
 * one spacing, everywhere — pages used to each roll their own (four title
 * sizes, five breadcrumb styles).
 */
export function PageHeader({
    icon,
    title,
    subtitle,
    breadcrumbs,
    actions,
    hideActionsOnMobile = false,
}: PageHeaderProps) {
    const section = useContext(SectionHeaderContext);
    return (
        <Box component="header" sx={{ mb: section ? 2.5 : 3 }}>
            {breadcrumbs && breadcrumbs.length > 0 && <Breadcrumb items={breadcrumbs} />}
            {/* Desktop: a grid — title over subtitle on the left, the actions spanning
                both on the right. Phones: title + actions are one row (the title wraps
                between words beside them; the actions only drop when they can't fit next
                to the title's longest word) and the subtitle runs full width below. The
                title and subtitle used to share one box, so a long subtitle widened it
                and pushed the actions under the subtitle. */}
            <Box
                sx={{
                    display: { xs: 'block', md: 'grid' },
                    gridTemplateColumns: 'minmax(0, 1fr) auto',
                    gridTemplateAreas: '"title actions" "subtitle actions"',
                    columnGap: 2,
                }}
            >
                <Box
                    data-testid="page-header-title-row"
                    sx={{
                        // `contents` on desktop: title and actions become the grid's items.
                        display: { xs: 'flex', md: 'contents' },
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        columnGap: 1,
                        rowGap: 1,
                    }}
                >
                    <Typography
                        variant={section ? 'h2' : 'h1'}
                        sx={{
                            ...PAGE_TITLE_SX,
                            ...(section && {
                                fontSize: { xs: '1.25rem', md: '1.375rem' },
                                fontWeight: 600,
                            }),
                            gridArea: 'title',
                            // Basis 0 + the flex item's min-content floor: it gives up
                            // width to the actions down to its longest word, then wraps.
                            // The heavy grow weight keeps the free space on its side while
                            // the actions share its line.
                            flex: '999 1 0',
                        }}
                    >
                        {icon && <PageTitleIcon name={icon} />}
                        {title}
                    </Typography>
                    {actions && (
                        <Box
                            data-testid="page-header-actions"
                            sx={{
                                gridArea: 'actions',
                                display: hideActionsOnMobile ? { xs: 'none', md: 'flex' } : 'flex',
                                alignItems: 'center',
                                justifyContent: 'flex-end',
                                flexWrap: { xs: 'nowrap', md: 'wrap' },
                                gap: { xs: 0.5, md: 1 },
                                ml: 'auto',
                                // Dropped onto a line of their own, the actions fill it,
                                // so a segmented control can stretch full width.
                                flex: { xs: '1 0 auto', md: 'none' },
                                alignSelf: { md: 'start' },
                                // Desktop: centred on the title's line, not the whole block.
                                minHeight: { md: 43 },
                            }}
                        >
                            {actions}
                        </Box>
                    )}
                </Box>
                {subtitle && (
                    <Typography component="div" sx={{ ...PAGE_SUBTITLE_SX, gridArea: 'subtitle' }}>
                        {subtitle}
                    </Typography>
                )}
            </Box>
        </Box>
    );
}
