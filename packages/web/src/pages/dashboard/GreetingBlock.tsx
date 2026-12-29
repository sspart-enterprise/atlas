// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';
import { randomGreeting } from './greetingMessages.js';
import { SspartText } from '@sspart/ui/layout';

interface IGreetingBlockProps {
    ownerFirstName: string;
    awaitingCount: number;
}

export function GreetingBlock({ ownerFirstName, awaitingCount }: IGreetingBlockProps) {
    // Pick a random greeting from the time-appropriate bucket once per
    // mount. Reading on each render would force a useEffect just to keep
    // the local clock fresh; once per mount is enough — the user re-enters
    // the Dashboard often enough to see the rotation.
    const [greeting] = useState(() => randomGreeting());
    const kicker = `${greeting.toUpperCase()}, ${ownerFirstName.toUpperCase()}`;

    const sentenceOne =
        awaitingCount === 0
            ? 'Nothing needs you.'
            : awaitingCount === 1
              ? '1 thing needs you.'
              : `${awaitingCount} things need you.`;
    const sentenceTwo = awaitingCount === 0 ? 'Everything is in motion.' : 'The rest is in motion.';

    return (
        <Box sx={{ minWidth: 0 }}>
            <SspartText
                variant='caption2'
                tone='secondary'
                weight={600}
                as='p'
                sx={{
                    mb: 0.5
                }}>
                {kicker}
            </SspartText>
            <SspartText
                variant='h3'
                weight={700}
                as='h1'>
                {sentenceOne}{' '}
                <Box component="span" sx={{ color: COLOR.warning.fg }}>
                    {sentenceTwo}
                </Box>
            </SspartText>
        </Box>
    );
}
