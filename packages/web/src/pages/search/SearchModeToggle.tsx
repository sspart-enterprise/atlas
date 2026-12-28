import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../../theme/colors.js';

import { SspartIcon } from '@sspart/ui/icon';

export type SearchMode = 'filters' | 'query';

interface Props {
    mode: SearchMode;
    onChange: (mode: SearchMode) => void;
}

export function SearchModeToggle({ mode, onChange }: Props) {
    return (
        <Box
            sx={{
                display: 'inline-flex',
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '8px',
                p: 0.25,
            }}
        >
            {(['filters', 'query'] as const).map((m) => {
                const active = mode === m;
                return (
                    <Box
                        key={m}
                        role="button"
                        tabIndex={0}
                        onClick={() => onChange(m)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onChange(m);
                            }
                        }}
                        sx={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 0.5,
                            px: 1,
                            py: 0.5,
                            borderRadius: '6px',
                            background: active ? COLOR.neutral.bg : 'transparent',
                            cursor: 'pointer',
                            transition: 'background 150ms ease',
                            '&:hover': {
                                background: active ? COLOR.neutral.bg : COLOR.neutral.bg,
                            },
                        }}
                    >
                        <SspartIcon
                            name={m === 'filters' ? 'sliders' : 'code'}
                            size={16}
                            style={{
                                color: active ? COLOR.text.primary : COLOR.text.secondary
                            }} />
                        <Typography
                            component="span"
                            sx={{
                                fontSize: 12.5,
                                fontWeight: 500,
                                color: active ? COLOR.text.primary : COLOR.text.secondary,
                            }}
                        >
                            {m === 'filters' ? 'Filters' : 'Query'}
                        </Typography>
                    </Box>
                );
            })}
        </Box>
    );
}
