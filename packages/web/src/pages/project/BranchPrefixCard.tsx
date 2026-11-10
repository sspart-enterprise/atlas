import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { BRANCH_PREFIX_RE_SOURCE, type IProject } from '@atlas/shared';
import { useUpdateProject } from '../../hooks/useProjects.js';
import { useToast } from '../../hooks/useToast.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';

interface Props {
    project: IProject;
}

const PREFIX_RE = new RegExp(BRANCH_PREFIX_RE_SOURCE);

/**
 * The first segment of every branch Atlas creates for this project. Only new
 * branches use it: runs and sessions already started keep the branch they have.
 */
export function BranchPrefixCard({ project }: Props) {
    const update = useUpdateProject();
    const toast = useToast();
    const [draft, setDraft] = useState(project.branch_prefix);
    const [error, setError] = useState<string | null>(null);

    const valid = PREFIX_RE.test(draft);
    const dirty = draft !== project.branch_prefix;

    async function save() {
        setError(null);
        try {
            await update.mutateAsync({ id: project.id, data: { branch_prefix: draft } });
            toast.show({ message: 'Branch prefix saved' });
        } catch (e) {
            // api.ts always throws an Error carrying the API's message.
            setError((e as Error).message);
        }
    }

    return (
        <Box sx={{ mb: 5 }}>
            <Typography sx={{ fontSize: 16, fontWeight: 600, color: ATLAS_PALETTE.slate, mb: 0.5 }}>
                Branch prefix
            </Typography>
            <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mb: 2, lineHeight: 1.5 }}>
                New workflow and terminal branches start with this, e.g.{' '}
                <Box component="span" sx={{ fontFamily: 'mono' }}>
                    {valid ? draft : project.branch_prefix}/wf/{project.issue_key_prefix}-12
                </Box>
                . Existing branches keep their names.
            </Typography>
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
                <TextField
                    label="Branch prefix"
                    size="small"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value.trim())}
                    error={!valid || error !== null}
                    helperText={
                        !valid ? 'Lowercase letters, digits, ".", "_" or "-"; no slash' : error
                    }
                    disabled={update.isPending}
                    sx={{ minWidth: 280 }}
                />
                <Button
                    variant="contained"
                    onClick={() => void save()}
                    disabled={!dirty || !valid || update.isPending}
                >
                    Save
                </Button>
            </Box>
        </Box>
    );
}
