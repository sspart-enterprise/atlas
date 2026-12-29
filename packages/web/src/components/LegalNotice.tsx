// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { SspartText } from '@sspart/ui/layout';
import { COLOR } from '../theme/colors.js';

const LICENCE_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';
const NOTICE_URL = 'https://github.com/sspart-enterprise/atlas/blob/main/NOTICE';

const link = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noreferrer" style={{ color: COLOR.brand.fg }}>
        {text}
    </a>
);

/** Appropriate Legal Notices (AGPL section 0): copyright, no warranty, the right to convey, where the licence is. NOTICE term 1 relies on it. */
export function LegalNotice({ align = 'left' }: { align?: 'left' | 'center' }) {
    return (
        <SspartText variant="caption" tone="secondary" as="p" align={align}>
            © 2026 Sspart Enterprise Private Limited. Atlas is free software: you may use, share and change it, also
            commercially, under the {link(LICENCE_URL, 'GNU AGPL, version 3')} with{' '}
            {link(NOTICE_URL, 'additional terms')}. It comes with no warranty.
        </SspartText>
    );
}
