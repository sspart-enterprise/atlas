// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { forwardRef, type AnchorHTMLAttributes, type ElementType, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router-dom';
import Box from '@mui/material/Box';
import type { SxProps, Theme } from '@mui/material/styles';
import { COLOR } from '../theme/colors.js';

/** The router's Link under the name library parts use: they pass `href`. */
export const RouterLink = forwardRef<
    HTMLAnchorElement,
    AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }
>(function RouterLink({ href, ...rest }, ref) {
    return <Link ref={ref} to={href} {...rest} />;
});

type TextLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
    /** 'always' inside a sentence, where colour alone doesn't mark a link. */
    underline?: 'hover' | 'always' | 'none';
    sx?: SxProps<Theme>;
    ref?: Ref<HTMLAnchorElement>;
} & ({ to: string; href?: never } | { to?: never; href: string | undefined });

/** A link in text: `to` for a page in Atlas, `href` for anywhere else. */
export function TextLink({ to, href, underline = 'hover', sx, ...rest }: TextLinkProps) {
    return (
        <Box
            component={(to === undefined ? 'a' : Link) as ElementType}
            to={to}
            href={href}
            sx={[
                {
                    color: COLOR.brand.fg,
                    textDecoration: underline === 'always' ? 'underline' : 'none',
                    ...(underline === 'hover' && { '&:hover': { textDecoration: 'underline' } }),
                },
                ...(Array.isArray(sx) ? sx : [sx]),
            ]}
            {...rest}
        />
    );
}

/** The keyboard's way into a row whose click is for the mouse. */
export function RowLink({ href, children }: { href: string; children: ReactNode }) {
    return (
        <TextLink to={href} onClick={(e) => e.stopPropagation()} sx={{ fontWeight: 600 }}>
            {children}
        </TextLink>
    );
}
