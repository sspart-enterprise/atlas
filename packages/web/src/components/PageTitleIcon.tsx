// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';

import { SspartIcon } from '@sspart/ui/icon';
import { iconFor } from '../theme/icons.js';

/**
 * The icon in front of a page's title — the same glyph the page has in the
 * sidenav, so a page and its nav entry read as one. Sized in `em` so it
 * matches whatever heading it sits in; place it as the heading's first child.
 *
 *   <Typography variant="h1" …><PageTitleIcon name="flag" />Tasks</Typography>
 */
export function PageTitleIcon({ name }: { name: string }) {
    return (
        <Box
            component="span"
            aria-hidden="true"
            sx={{
                display: 'inline-flex',
                fontSize: '1em',

                // The glyph is ligature text: keep it out of a copied title.
                userSelect: 'none',

                color: COLOR.brand.fg,
                verticalAlign: '-0.14em',
                mr: '0.25em'
            }}>
            <SspartIcon name={iconFor(name)} size={24} />
        </Box>
    );
}
