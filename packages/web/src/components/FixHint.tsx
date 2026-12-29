// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import type { IFailureHint } from '@atlas/shared';
import { useCurrentUser } from '../hooks/useAuth.js';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartIconButton } from '@sspart/ui/button';

import { TextLink } from './RouterLink.js';

/**
 * The fix for a failure (ADR 0049): what is wrong, what to do, the command to run and where to go.
 * An `/admin` link is hidden from a viewer who is not an org admin (F17; the API strips it too).
 */
export function FixHint({ hint }: { hint: IFailureHint | null | undefined }) {
    const me = useCurrentUser();
    const [copied, setCopied] = useState(false);
    if (!hint) return null;
    const link = hint.link && (!hint.link.href.startsWith('/admin') || me?.org_role === 'admin') ? hint.link : null;
    const copy = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        } catch {
            // Clipboard can fail outside a secure context; the command is still selectable.
        }
    };
    return (
        <Box data-testid="fix-hint" sx={{ fontSize: 12.5, lineHeight: 1.55, mt: 0.25, flexBasis: '100%' }}>
            <Box sx={{ fontWeight: 600 }}>{hint.message}</Box>
            <Box>
                <Box component="span" sx={{ fontWeight: 600 }}>
                    Fix:
                </Box>{' '}
                {hint.fix}
                {link && (
                    <>
                        {' '}
                        <TextLink to={link.href} underline="always">
                            {link.label}
                        </TextLink>
                    </>
                )}
            </Box>
            {hint.command && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, mt: 0.25 }}>
                    <Box
                        component="code"
                        sx={{
                            fontFamily: font.mono,
                            fontSize: 12,
                            px: 0.5,
                            py: 0.125,
                            borderRadius: 1,
                            bgcolor: 'action.hover',
                            overflowWrap: 'anywhere',
                        }}
                    >
                        {hint.command}
                    </Box>
                    <SspartIconButton
                        icon={<SspartIcon
                            name={copied ? 'check' : 'copy'}
                            size={16}
                            style={{
                                color: COLOR.text.secondary
                            }} />}
                        label={copied ? 'Copied' : 'Copy command'}
                        size="small"
                        onClick={() => void copy(hint.command ?? '')} />
                </Box>
            )}
        </Box>
    );
}
