// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { useNavigate } from 'react-router-dom';
import { COLOR } from '../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    projectId?: string;
    name: string;
    size?: 'sm' | 'md';
    clickable?: boolean;
}

export function ProjectTag({ projectId, name, size = 'sm', clickable = false }: Props) {
    const navigate = useNavigate();
    const handleClick =
        clickable && projectId
            ? (e: React.MouseEvent) => {
                  e.stopPropagation();
                  navigate(`/projects/${projectId}`);
              }
            : undefined;

    const fontSize = size === 'sm' ? 11 : 12;
    const iconSize = size === 'sm' ? 12 : 14;

    return (
        <Box
            // Mouse only: every clickable tag sits inside a row that is itself a button or
            // link (TaskTable, SearchResults), and a tab stop inside one is
            // nested-interactive (axe, WCAG 4.1.2). The row's own page links the project.
            onClick={handleClick}
            sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                height: size === 'sm' ? 20 : 22,
                px: '8px',
                borderRadius: '6px',
                background: 'rgba(46,46,46,.05)',
                border: `1px solid ${COLOR.border.base}`,
                cursor: handleClick ? 'pointer' : 'default',
                transition: 'all 150ms ease',
                '&:hover': handleClick
                    ? { background: 'rgba(46,46,46,.08)', borderColor: COLOR.border.control }
                    : undefined,
                flexShrink: 0,
            }}
        >
            <SspartIcon
                name='folder'
                size={iconSize}
                style={{
                    color: COLOR.text.secondary
                }} />
            <SspartText
                tone='secondary'
                weight={500}
                mono
                sx={{
                    fontSize,
                    lineHeight: 1
                }}>
                {name}
            </SspartText>
        </Box>
    );
}
