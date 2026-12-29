// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Suspense, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import type { IOnboardingStatus, OnboardingStepId } from '@atlas/shared';
import { RunnerInstallCommands } from '../../components/RunnerInstallCommands.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useOnboarding } from '../../hooks/useOnboarding.js';
import { VISUALLY_HIDDEN } from '../../theme/tokens.js';
import { COLOR } from '../../theme/colors.js';
import { getStartedHidden, setGetStartedHidden } from '../../utils/getStarted.js';
import { lazyNamed } from '../../utils/lazyNamed.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartButton, SspartIconButton } from '@sspart/ui/button';

import { SspartText, SspartCard } from '@sspart/ui/layout';

const NewProjectModal = lazyNamed(() => import('../projects/NewProjectModal.js'), 'NewProjectModal');

const ORG_STEPS: ReadonlySet<OnboardingStepId> = new Set(['sso', 'git_credential']);

function LinkButton({ to, children }: { to: string; children: ReactNode }) {
    return (
        <SspartButton tone='neutral' variant='outline' component={RouterLink} to={to} size="small">
            {children}
        </SspartButton>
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
                        <Box sx={{ mt: 0.5 }}>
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
                            <Box component="span" sx={{ display: 'block', mt: 0.25 }}>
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
                          <SspartButton tone='neutral' variant='outline' size="small" onClick={newProject}>
                              New project
                          </SspartButton>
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
        <Box component="li" sx={{ display: 'flex', gap: 0.75, py: 0.75, borderTop: `1px solid ${COLOR.border.base}` }}>
            <SspartIcon
                name={done ? 'check-circle' : 'circle'}
                size={20}
                style={{
                    color: done ? COLOR.success.text : COLOR.text.secondary,
                    marginTop: 1
                }} />
            <Box component="span" sx={VISUALLY_HIDDEN}>
                {done ? 'Done' : 'Not done yet'}
            </Box>
            <Box sx={{ minWidth: 0, flex: 1 }}>
                <SspartText weight={600} as='h3'>
                    {copy.title}
                </SspartText>
                <SspartText
                    variant='body3'
                    tone='secondary'
                    as='div'
                    sx={{
                        mt: 0.125,
                        mb: done ? 0 : 0.5
                    }}>
                    {copy.body}
                </SspartText>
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
        <SspartCard
            as="section"
            aria-labelledby="get-started-title"
            sx={{
                mb: 2
            }}>
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <SspartText variant='h5' as='h2' id="get-started-title">
                        Get started
                    </SspartText>
                    <SspartText
                        variant='body3'
                        tone='secondary'
                        sx={{
                            mt: 0.25
                        }}>
                        Atlas runs AI CLIs on machines you control, with your own logins and toolchains.
                    </SspartText>
                </Box>
                <SspartText
                    variant='caption'
                    tone='secondary'
                    mono
                    as='p'
                    sx={{
                        mt: 0.25
                    }}>
                    {done} of {data.steps.length} done
                </SspartText>
                <SspartIconButton
                    icon='x'
                    label="Hide the Get started checklist"
                    size="small"
                    onClick={() => {
                        setGetStartedHidden(me.id, true);
                        setHidden(true);
                    }} />
            </Box>
            <Box component="ul" sx={{ listStyle: 'none', m: 0, mt: 1, p: 0 }}>
                {data.steps.filter((s) => !ORG_STEPS.has(s.id)).map(row)}
            </Box>
            {orgSteps.length > 0 && (
                <>
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        as='h3'
                        sx={{
                            display: 'block',
                            mt: 1
                        }}>
                        Your organisation
                    </SspartText>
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
        </SspartCard>
    );
}
