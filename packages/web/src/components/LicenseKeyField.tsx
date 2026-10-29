import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import { TYPOGRAPHY } from '../theme/tokens.js';

/** A licence token: paste the key, or load it from the licence file. */
export function LicenseKeyField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
    return (
        <Stack spacing={1}>
            <TextField
                label="License key"
                value={value}
                onChange={(e) => onChange(e.target.value)}
                multiline
                minRows={3}
                slotProps={{ htmlInput: { spellCheck: false, sx: { fontFamily: TYPOGRAPHY.fontFamilyMono, wordBreak: 'break-all' } } }}
            />
            <Button component="label" variant="outlined" sx={{ alignSelf: 'flex-start' }}>
                Upload license file
                <input
                    hidden
                    type="file"
                    accept=".lic,.txt,.key,text/plain"
                    aria-label="License file"
                    onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void file.text().then((t) => onChange(t.trim()));
                        e.target.value = '';
                    }}
                />
            </Button>
        </Stack>
    );
}
