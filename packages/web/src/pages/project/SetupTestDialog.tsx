import { useState } from 'react';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { useMutation } from '@tanstack/react-query';
import type { IProjectRepo } from '@atlas/shared';
import { runnerEnvApi } from '../../api/runner-env.js';
import { ApiErrorAlert } from '../../components/ApiErrorAlert.js';
import { RunnerPicker } from '../../components/RunnerPicker.js';
import { useProject } from '../../hooks/useProjects.js';
import { useSetupTestStream } from '../../hooks/useSetupTestStream.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { SspartButton } from '@sspart/ui/button';

/** "Test on my runner": the repo's saved setup script in a scratch checkout on my runner, streamed. */
export function SetupTestDialog({ projectId, repo, onClose }: { projectId: string; repo: IProjectRepo; onClose: () => void }) {
    const { data: project } = useProject(projectId);
    const [runnerId, setRunnerId] = useState('');
    const [testId, setTestId] = useState<string | null>(null);
    const runs = useSetupTestStream(repo.id);
    const start = useMutation({
        mutationFn: () => runnerEnvApi.setupTest(projectId, repo.id, runnerId),
        onSuccess: (r) => setTestId(r.test_id),
    });
    const run = testId ? runs[testId] : undefined;
    const running = start.isPending || (testId !== null && !run?.done);
    const verdict = run?.done
        ? run.done.timedOut
            ? 'Setup timed out'
            : run.done.ok
              ? `Setup passed in ${run.done.seconds} s`
              : `Setup failed (exit ${run.done.exitCode})`
        : null;

    return (
        <Dialog open onClose={onClose} fullWidth maxWidth="md" aria-labelledby="setup-test-title">
            <DialogTitle id="setup-test-title">Test {repo.name} setup on my runner</DialogTitle>
            <DialogContent dividers>
                <Typography sx={{ fontSize: 13, color: COLOR.text.secondary, mb: 1 }}>
                    Runs in a scratch checkout on your machine. Nothing is committed and no Task is created. Secrets are masked.
                </Typography>
                <RunnerPicker value={runnerId} onChange={setRunnerId} disabled={running} requiredTools={project?.required_tools ?? []} />
                {start.error && <ApiErrorAlert error={start.error} sx={{ mb: 1 }} />}
                {testId && (
                    <Box
                        component="pre"
                        role="log"
                        aria-live="polite"
                        aria-label="Setup test output"
                        sx={{
                            m: 0,
                            p: 0.75,
                            minHeight: 120,
                            maxHeight: 400,
                            overflow: 'auto',
                            bgcolor: 'action.hover',
                            borderRadius: 1,
                            fontFamily: font.mono,
                            fontSize: 12,
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                        }}
                    >
                        {(run?.lines ?? []).join('\n')}
                        {verdict ? `${run?.lines.length ? '\n' : ''}${verdict}` : running ? `${run?.lines.length ? '\n' : ''}Running…` : ''}
                    </Box>
                )}
            </DialogContent>
            <DialogActions>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>Close</SspartButton>
                <SspartButton disabled={!runnerId || running} onClick={() => start.mutate()}>
                    Run test
                </SspartButton>
            </DialogActions>
        </Dialog>
    );
}
