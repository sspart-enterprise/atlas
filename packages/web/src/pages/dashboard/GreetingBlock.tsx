import { useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../../theme/colors.js';
import { randomGreeting } from './greetingMessages.js';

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
            <Typography
                sx={{
                    fontSize: '0.6875rem',
                    fontWeight: 600,
                    color: COLOR.text.secondary,
                    mb: 0.5
                }}
            >
                {kicker}
            </Typography>
            <Typography
                variant='h3'
                sx={{
                    fontSize: '2.25rem',
                    fontWeight: 700,
                    lineHeight: 1.2,
                    letterSpacing: '-0.01em',
                    color: COLOR.text.primary,
                }}
                component='h1'>
                {sentenceOne}{' '}
                <Box component="span" sx={{ color: COLOR.warning.fg }}>
                    {sentenceTwo}
                </Box>
            </Typography>
        </Box>
    );
}
