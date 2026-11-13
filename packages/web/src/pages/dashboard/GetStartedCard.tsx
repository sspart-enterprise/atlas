import { Suspense, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import type { IOnboardingStatus, OnboardingStepId } from '@atlas/shared';
import { RunnerInstallCommands } from '../../components/RunnerInstallCommands.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useOnboarding } from '../../hooks/useOnboarding.js';
import { ATLAS_PALETTE, TYPOGRAPHY, VISUALLY_HIDDEN } from '../../theme/tokens.js';
import { getStartedHidden, setGetStartedHidden } from '../../utils/getStarted.js';
import { lazyNamed } from '../../utils/lazyNamed.js';

const NewProjectModal = lazyNamed(() => import('../projects/NewProjectModal.js'), 'NewProjectModal');

const ORG_STEPS: ReadonlySet<OnboardingStepId> = new Set(['sso', 'license', 'git_credential']);

function LinkButton({ to, children }: { to: string; children: ReactNode }) {
    return (
        <Button component={RouterLink} to={to} size="small" variant="outlined" sx={{ textTransform: 'none' }}>
            {children}
        </Button>
    );
}

interface StepCopy {
    title: string;
    body: ReactNode;
    action: ReactNode;
}

function stepCopy(id: OnboardingStepId, s: IOnboardingStatus, admin: boolean, newProject: () => void): StepCopy {
    switch (id) {
        case 'runner':
            return {
                title: 'Install a runner on your machine',
                body: 'The runner works on Tasks with your git, CLI logins and toolchains. Run these where the work should happen, then approve the code it prints.',
                action: (
                    <Box sx={{ width: '100%' }}>
                        <RunnerInstallCommands />
                        <Box sx={{ mt: 1 }}>
                            <LinkButton to="/runners/connect">Approve a connection</LinkButton>
                        </Box>
                    </Box>
                ),
            };
        case 'cli':
            return {
                title: 'Log in to an AI CLI on that runner',
                body: (
                    <>
                        Atlas uses the logins already on the machine: Claude Code, Codex, Copilot, Gemini or OpenCode. No AI keys are stored in Atlas.
                        {s.runner_simulated && (
                            <Box component="span" sx={{ display: 'block', mt: 0.5 }}>
                                Your runner was started with ATLAS_AI_ENABLED=false. Restart it without that to use a real CLI.
                            </Box>
                        )}
                    </>
                ),
                action:
                    s.runner_id && s.runner_name ? (
                        <LinkButton to={`/runners/${s.runner_id}`}>Check {s.runner_name}</LinkButton>
                    ) : (
                        <LinkButton to="/runners">My runners</LinkButton>
                    ),
            };
        case 'project':
            return admin
                ? {
                      title: 'Add your first project',
                      body: 'Point Atlas at a repository on GitHub, GitLab, Bitbucket or any HTTPS git host.',
                      action: (
                          <Button size="small" variant="outlined" onClick={newProject} sx={{ textTransform: 'none' }}>
                              New project
                          </Button>
                      ),
                  }
                : {
                      title: 'Join a project',
                      body: 'Projects are shared by your admins. Ask one to add you, or to add you to a team that has a project.',
                      action: <LinkButton to="/projects">Projects</LinkButton>,
                  };
        case 'first_pr':
            return {
                title: 'Run your first Task to a pull request',
                body: 'Write a one-line goal and submit it with Quick change: Coder, Code Reviewer, a test gate and one PR.',
                action: s.quick_workflow_id ? (
                    <LinkButton to={`/tasks/new?workflow=${encodeURIComponent(s.quick_workflow_id)}`}>New Task</LinkButton>
                ) : admin ? (
                    <LinkButton to="/agents/marketplace/workflows/quick">Add Quick change</LinkButton>
                ) : (
                    <LinkButton to="/tasks/new">New Task</LinkButton>
                ),
            };
        case 'sso':
            return {
                title: 'Turn on single sign-on',
                body: 'OIDC or SAML with your identity provider. SCIM can then remove leavers.',
                action: <LinkButton to="/admin/sso">Admin → SSO</LinkButton>,
            };
        case 'license':
            return {
                title: 'Add your licence',
                body: 'Paste the licence key you received. Seats come from it.',
                action: <LinkButton to="/admin/license">Admin → Licence</LinkButton>,
            };
        case 'git_credential':
            return {
                title: 'Add a git credential',
                body: 'Lets Atlas open and follow pull requests on the server. Without one, each runner uses its own gh or glab login.',
                action: <LinkButton to="/admin/credentials">Service credentials</LinkButton>,
            };
    }
}

function StepRow({ done, copy }: { done: boolean; copy: StepCopy }) {
    return (
        <Box component="li" sx={{ display: 'flex', gap: 1.5, py: 1.5, borderTop: `1px solid ${ATLAS_PALETTE.slate10}` }}>
            <Box
                component="span"
                aria-hidden="true"
                className="material-symbols-rounded"
                sx={{ fontSize: 20, color: done ? ATLAS_PALETTE.successFg : ATLAS_PALETTE.slate40, flexShrink: 0, mt: 0.25 }}
            >
                {done ? 'check_circle' : 'radio_button_unchecked'}
            </Box>
            <Box component="span" sx={VISUALLY_HIDDEN}>
                {done ? 'Done' : 'Not done yet'}
            </Box>
            <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography component="h3" sx={{ fontSize: 14, fontWeight: 600, color: ATLAS_PALETTE.slate }}>
                    {copy.title}
                </Typography>
                <Typography component="div" sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mt: 0.25, mb: done ? 0 : 1 }}>
                    {copy.body}
                </Typography>
                {!done && copy.action}
            </Box>
        </Box>
    );
}

/** The Dashboard's Get started checklist (Wave 11): every step worked out by the server from data. */
export function GetStartedCard() {
    const me = useCurrentUser();
    const [hidden, setHidden] = useState(() => (me ? getStartedHidden(me.id) : false));
    const { data } = useOnboarding(!hidden);
    const [newProjectOpen, setNewProjectOpen] = useState(false);
    if (!me || !data || hidden || data.steps.every((s) => s.done)) return null;

    const admin = me.org_role === 'admin';
    const done = data.steps.filter((s) => s.done).length;
    const row = (s: IOnboardingStatus['steps'][number]) => (
        <StepRow key={s.id} done={s.done} copy={stepCopy(s.id, data, admin, () => setNewProjectOpen(true))} />
    );
    const orgSteps = data.steps.filter((s) => ORG_STEPS.has(s.id));

    return (
        <Paper variant="outlined" component="section" aria-labelledby="get-started-title" sx={{ p: 3, mb: 4 }}>
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 2 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography id="get-started-title" component="h2" sx={{ fontSize: 18, fontWeight: 600, color: ATLAS_PALETTE.slate }}>
                        Get started
                    </Typography>
                    <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mt: 0.5 }}>
                        Atlas runs AI CLIs on machines you control, with your own logins and toolchains.
                    </Typography>
                </Box>
                <Typography sx={{ fontFamily: TYPOGRAPHY.fontFamilyMono, fontSize: 12, color: ATLAS_PALETTE.slate60, mt: 0.5 }}>
                    {done} of {data.steps.length} done
                </Typography>
                <IconButton
                    size="small"
                    aria-label="Hide the Get started checklist"
                    onClick={() => {
                        setGetStartedHidden(me.id, true);
                        setHidden(true);
                    }}
                >
                    <Box component="span" className="material-symbols-rounded" aria-hidden="true" sx={{ fontSize: 18 }}>
                        close
                    </Box>
                </IconButton>
            </Box>
            <Box component="ul" sx={{ listStyle: 'none', m: 0, mt: 2, p: 0 }}>
                {data.steps.filter((s) => !ORG_STEPS.has(s.id)).map(row)}
            </Box>
            {orgSteps.length > 0 && (
                <>
                    <Typography variant="overline" component="h3" sx={{ display: 'block', mt: 2, color: ATLAS_PALETTE.slate60 }}>
                        Your organisation
                    </Typography>
                    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                        {orgSteps.map(row)}
                    </Box>
                </>
            )}
            {newProjectOpen && (
                <Suspense fallback={null}>
                    <NewProjectModal open={newProjectOpen} onClose={() => setNewProjectOpen(false)} />
                </Suspense>
            )}
        </Paper>
    );
}
