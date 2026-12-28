import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { SspartTagsInput } from '@sspart/ui/inputs';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    labels: string[];
    onChange: (next: string[]) => void;
    suggestions: string[];
    /** Optional helper text under the field. */
    helperText?: string;
}

export function LabelsFormField({ labels, onChange, suggestions, helperText }: Props) {
    return (
        <Box>
            <SspartText
                variant='caption'
                tone='secondary'
                weight={600}
                as='p'
                sx={{
                    mb: 0.75
                }}>
                Labels{' '}
                <Box component="span" sx={{ color: COLOR.text.secondary, fontWeight: 400 }}>
                    — optional, press Enter to add
                </Box>
            </SspartText>
            <SspartTagsInput
                aria-label="Labels"
                mono
                value={labels}
                onChange={onChange}
                suggestions={suggestions.filter((s) => !labels.includes(s))}
                max={20}
                maxLength={40}
                placeholder={labels.length === 0 ? 'Type a label and press Enter…' : ''}
                hint={helperText ?? ''}
            />
        </Box>
    );
}
