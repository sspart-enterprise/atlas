import { useState } from 'react';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import LinkRounded from '@mui/icons-material/LinkRounded';
import CheckRounded from '@mui/icons-material/CheckRounded';
import { COLOR } from '../theme/colors.js';

interface Props {
    url?: string | undefined;
    size?: number | undefined;
}

export function CopyLinkButton({ url, size = 16 }: Props) {
    const [copied, setCopied] = useState(false);

    const handleClick = async () => {
        const target = url ?? (typeof window !== 'undefined' ? window.location.href : '');
        if (!target) return;
        try {
            await navigator.clipboard.writeText(target);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        } catch {
            // Clipboard write can fail in non-secure contexts; silently no-op
            // rather than throwing — the user can still copy the URL bar.
        }
    };

    return (
        <Tooltip title={copied ? 'Copied' : 'Copy link'} placement="top">
            <IconButton
                size="small"
                onClick={handleClick}
                sx={{
                    p: 0.125,
                    color: copied ? COLOR.brand.fg : COLOR.text.secondary,
                    '&:hover': { color: COLOR.text.primary },
                }}
            >
                {copied ? (
                    <CheckRounded sx={{ fontSize: size }} />
                ) : (
                    <LinkRounded sx={{ fontSize: size }} />
                )}
            </IconButton>
        </Tooltip>
    );
}
