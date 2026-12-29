// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';

import { SspartIconButton } from '@sspart/ui/button';

interface Props {
    url?: string | undefined;
}

export function CopyLinkButton({ url }: Props) {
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
        <SspartIconButton
            icon={copied ? 'check' : 'link'}
            label={copied ? 'Copied' : 'Copy link'}
            tone='brand'
            size="small"
            onClick={handleClick} />
    );
}
