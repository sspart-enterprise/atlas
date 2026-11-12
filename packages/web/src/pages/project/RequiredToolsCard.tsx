import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { RUNNER_PROBED_TOOLS, RunnerToolNameSchema } from '@atlas/shared';
import { useProject, useUpdateProject } from '../../hooks/useProjects.js';
import { useRunners } from '../../hooks/useRunners.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';

const TOOL_RULE = 'Lowercase letters, digits and . _ + - (up to 40 characters).';

/** Toolchains a runner must report before this project's Tasks go to it. Project admins only. */
export function RequiredToolsCard({ projectId }: { projectId: string }) {
    const { canAdmin } = useProjectRole(projectId);
    const { data: project } = useProject(projectId);
    if (!canAdmin || !project) return null;
    return <RequiredToolsForm key={project.required_tools.join(',')} projectId={projectId} saved={project.required_tools} />;
}

function RequiredToolsForm({ projectId, saved }: { projectId: string; saved: string[] }) {
    const update = useUpdateProject();
    const { data: runners } = useRunners('mine');
    const [tools, setTools] = useState<string[]>(saved);
    const bad = tools.filter((t) => !RunnerToolNameSchema.safeParse(t).success);
    const dirty = tools.join(',') !== saved.join(',');
    const mine = (runners ?? []).filter((r) => !r.revoked_at);
    return (
        <Paper variant="outlined" component="section" sx={{ p: 2.5, mb: 3 }}>
            <Typography component="h2" sx={{ fontSize: 16, fontWeight: 600, color: ATLAS_PALETTE.slate }}>
                Required tools
            </Typography>
            <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mt: 0.5, mb: 2 }}>
                Tasks in this project only run on runners that have these. Runners report what they have on their page.
            </Typography>
            {update.error && (
                <Alert severity="error" sx={{ mb: 2 }}>
                    {update.error.message}
                </Alert>
            )}
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'flex-start' } }}>
                <Autocomplete
                    multiple
                    freeSolo
                    size="small"
                    options={[...RUNNER_PROBED_TOOLS]}
                    value={tools}
                    onChange={(_e, v) => setTools([...new Set(v.map((t) => t.trim().toLowerCase()).filter(Boolean))])}
                    sx={{ flex: 1, maxWidth: 520 }}
                    renderInput={(params) => (
                        <TextField
                            {...params}
                            label="Required tools"
                            error={bad.length > 0}
                            helperText={bad.length > 0 ? `${bad.join(', ')}: ${TOOL_RULE}` : 'Pick or type a tool, then press Enter.'}
                        />
                    )}
                />
                <Button
                    variant="contained"
                    disabled={!dirty || bad.length > 0 || tools.length > 20 || update.isPending}
                    onClick={() => update.mutate({ id: projectId, data: { required_tools: tools } })}
                >
                    Save
                </Button>
            </Stack>
            {saved.length > 0 && mine.length > 0 && (
                <Box component="ul" aria-label="My runners" sx={{ listStyle: 'none', m: 0, mt: 2, p: 0 }}>
                    {mine.map((r) => {
                        const missing = saved.filter((t) => !r.capabilities?.tools || !Object.hasOwn(r.capabilities.tools, t));
                        return (
                            <Box component="li" key={r.id} sx={{ fontSize: 13, py: 0.25 }}>
                                <Link component={RouterLink} to={`/runners/${r.id}`} underline="hover">
                                    {r.name}
                                </Link>
                                {': '}
                                {missing.length === 0 ? (
                                    'has all'
                                ) : (
                                    <Box component="span" sx={{ color: ATLAS_PALETTE.amber }}>
                                        missing {missing.join(', ')}
                                    </Box>
                                )}
                            </Box>
                        );
                    })}
                </Box>
            )}
        </Paper>
    );
}
