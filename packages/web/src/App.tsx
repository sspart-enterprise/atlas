import { Suspense, useEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Routes, Route, Outlet, Navigate, useLocation } from 'react-router-dom';
import Box from '@mui/material/Box';
import { Sidenav, Topbar, ErrorBoundary } from './components/index.js';
import { BrandedFallback } from './components/BrandedFallback.js';
import {
    PageTitleProvider,
    MobileAppBar,
    BottomNav,
    NavigationCurtain,
} from './components/shell/index.js';
import { useIsMobile } from './hooks/useIsMobile.js';
import { Toast } from './components/Toast.js';
import { ToastProvider } from './hooks/useToast.js';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts.js';
import { DraftGuardProvider } from './hooks/useDraftGuard.js';
import { MOBILE_SHELL, ATLAS_PALETTE } from './theme/tokens.js';
import { AuthGate } from './components/AuthGate.js';
import { useCurrentUser } from './hooks/useAuth.js';
import { LicenseBanner } from './components/LicenseBanner.js';
import { useSSE } from './hooks/useSSE.js';
import { ShellScrollContext } from './hooks/useShellVirtualizer.js';

// Route components are code-split: each page lands in its own chunk and is
// fetched on first navigation. See `utils/lazyNamed.ts` for why the helper
// exists (named-export modules vs React.lazy's default-export contract).
import { lazyNamed } from './utils/lazyNamed.js';

// Opens only on `?` or the Topbar button, so it stays out of the startup bundle.
const ShortcutsDialog = lazyNamed(() => import('./components/ShortcutsDialog.js'), 'ShortcutsDialog');
// Opens only from the mobile bottom bar's More: kept out of the startup bundle.
const MoreSheet = lazyNamed(() => import('./components/shell/MoreSheet.js'), 'MoreSheet');
const Dashboard = lazyNamed(() => import('./pages/Dashboard.js'), 'Dashboard');
const ScratchPad = lazyNamed(() => import('./pages/ScratchPad.js'), 'ScratchPad');
const Chat = lazyNamed(() => import('./pages/Chat.js'), 'Chat');
const Setup = lazyNamed(() => import('./pages/Setup.js'), 'Setup');
const Login = lazyNamed(() => import('./pages/Login.js'), 'Login');
const AdminLicense = lazyNamed(() => import('./pages/AdminLicense.js'), 'AdminLicense');
const AdminEmail = lazyNamed(() => import('./pages/AdminEmail.js'), 'AdminEmail');
const AdminConfigRepo = lazyNamed(() => import('./pages/AdminConfigRepo.js'), 'AdminConfigRepo');
const AdminOAuthApps = lazyNamed(() => import('./pages/AdminOAuthApps.js'), 'AdminOAuthApps');
const AdminAssistant = lazyNamed(() => import('./pages/AdminAssistant.js'), 'AdminAssistant');
const AdminSso = lazyNamed(() => import('./pages/AdminSso.js'), 'AdminSso');
const AdminOrg = lazyNamed(() => import('./pages/AdminOrg.js'), 'AdminOrg');
const AdminUsers = lazyNamed(() => import('./pages/AdminUsers.js'), 'AdminUsers');
const AdminTeams = lazyNamed(() => import('./pages/AdminTeams.js'), 'AdminTeams');
const AdminAudit = lazyNamed(() => import('./pages/AdminAudit.js'), 'AdminAudit');
const AdminBudgets = lazyNamed(() => import('./pages/AdminBudgets.js'), 'AdminBudgets');
const AdminSettings = lazyNamed(() => import('./pages/AdminSettings.js'), 'AdminSettings');
const AdminLayout = lazyNamed(() => import('./pages/AdminLayout.js'), 'AdminLayout');
const About = lazyNamed(() => import('./pages/About.js'), 'About');
const Runners = lazyNamed(() => import('./pages/Runners.js'), 'Runners');
const RunnerConnect = lazyNamed(() => import('./pages/RunnerConnect.js'), 'RunnerConnect');
const RunnerDetail = lazyNamed(() => import('./pages/RunnerDetail.js'), 'RunnerDetail');
const Projects = lazyNamed(() => import('./pages/Projects.js'), 'Projects');
const ProjectDetail = lazyNamed(() => import('./pages/ProjectDetail.js'), 'ProjectDetail');
const Tasks = lazyNamed(() => import('./pages/Tasks.js'), 'Tasks');
const TaskDetail = lazyNamed(() => import('./pages/TaskDetail.js'), 'TaskDetail');
const TaskNew = lazyNamed(() => import('./pages/TaskNew.js'), 'TaskNew');
const ProjectGuardrails = lazyNamed(
    () => import('./pages/ProjectGuardrails.js'),
    'ProjectGuardrails'
);
const SubTaskDetail = lazyNamed(() => import('./pages/SubTaskDetail.js'), 'SubTaskDetail');
const Queue = lazyNamed(() => import('./pages/Queue.js'), 'Queue');
const Search = lazyNamed(() => import('./pages/Search.js'), 'Search');
const NotFound = lazyNamed(() => import('./pages/NotFound.js'), 'NotFound');
const Terminal = lazyNamed(() => import('./pages/Terminal.js'), 'Terminal');
const TerminalSession = lazyNamed(() => import('./pages/TerminalSession.js'), 'TerminalSession');
const TerminalLayout = lazyNamed(() => import('./pages/TerminalLayout.js'), 'TerminalLayout');
const TerminalHistory = lazyNamed(() => import('./pages/TerminalHistory.js'), 'TerminalHistory');
const TerminalStandalone = lazyNamed(
    () => import('./pages/TerminalStandalone.js'),
    'TerminalStandalone'
);
const Agents = lazyNamed(() => import('./pages/Agents.js'), 'Agents');
const AgentDetail = lazyNamed(() => import('./pages/AgentDetail.js'), 'AgentDetail');
const Marketplace = lazyNamed(() => import('./pages/Marketplace.js'), 'Marketplace');
const MarketplaceAgentDetail = lazyNamed(
    () => import('./pages/MarketplaceAgentDetail.js'),
    'MarketplaceAgentDetail'
);
const MarketplaceWorkflowDetail = lazyNamed(
    () => import('./pages/MarketplaceWorkflowDetail.js'),
    'MarketplaceWorkflowDetail'
);
const AgentRunDetail = lazyNamed(() => import('./pages/AgentRunDetail.js'), 'AgentRunDetail');
const Workflows = lazyNamed(() => import('./pages/Workflows.js'), 'Workflows');
const WorkflowBuilder = lazyNamed(
    () => import('./pages/workflows/WorkflowBuilder.js'),
    'WorkflowBuilder'
);
const WorkflowRunDetail = lazyNamed(
    () => import('./pages/workflows/WorkflowRunDetail.js'),
    'WorkflowRunDetail'
);
const McpTools = lazyNamed(() => import('./pages/McpTools.js'), 'McpTools');
const FleetPerformance = lazyNamed(() => import('./pages/FleetPerformance.js'), 'FleetPerformance');
const Guardrails = lazyNamed(() => import('./pages/Guardrails.js'), 'Guardrails');
const Notifications = lazyNamed(() => import('./pages/Notifications.js'), 'Notifications');
const Reminders = lazyNamed(() => import('./pages/Reminders.js'), 'Reminders');
const Settings = lazyNamed(() => import('./pages/Settings.js'), 'Settings');
const Credentials = lazyNamed(() => import('./pages/Credentials.js'), 'Credentials');
const AnalyticsPage = lazyNamed(() => import('./pages/Analytics.js'), 'Analytics');
const AnalyticsProjectPage = lazyNamed(
    () => import('./pages/AnalyticsProject.js'),
    'AnalyticsProject'
);
const AnalyticsTaskPage = lazyNamed(() => import('./pages/AnalyticsTask.js'), 'AnalyticsTask');

// Freshness model: SSE drives invalidation on every server-side mutation
// (see `useSSE`), so explicit re-fetch on every mount was pure waste — it
// re-fired the same data on every navigation while SSE was already telling
// us "nothing changed". staleTime: 30 s + gcTime: 5 min means a navigation
// within the same minute paints from cache and skips the network entirely;
// SSE still drops stale entries the moment data actually changes server-side.
// Window-focus + reconnect refetches stay aggressive — those signal that the
// tab might be drifting from the source of truth.
export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            retry: false,
            staleTime: 30_000,
            gcTime: 5 * 60 * 1000,
            refetchOnWindowFocus: 'always',
            refetchOnReconnect: 'always',
        },
    },
});

function AppShell() {
    useSSE();
    // null = never opened: the dialog isn't loaded until the first open.
    const [shortcutsOpen, setShortcutsOpen] = useState<boolean | null>(null);
    // null = never opened: the sheet isn't loaded until the first open.
    const [moreOpen, setMoreOpen] = useState<boolean | null>(null);
    const isMobile = useIsMobile();
    const location = useLocation();
    // The one element that scrolls. Long lists virtualise against it.
    const scrollRef = useRef<HTMLDivElement | null>(null);
    useGlobalShortcuts({ onOpenShortcuts: () => setShortcutsOpen(true) });

    // Register the service worker once per mount. Silent failure is
    // intentional — browsers without SW support (or with permission
    // blocked at the OS level) shouldn't surface a toast. The push
    // subscribe / unsubscribe flow lives in usePushSubscription and
    // only runs after explicit Owner action in Settings.
    useEffect(() => {
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.register('/sw.js').catch(() => {});
        }
    }, []);

    return (
        <ToastProvider>
            <PageTitleProvider>
                <Box
                    sx={{
                        display: 'flex',
                        height: '100vh',
                        overflow: 'hidden',
                        background: ATLAS_PALETTE.pageBg,
                    }}
                >
                    {!isMobile && <Sidenav />}
                    <Box
                        sx={{
                            flex: 1,
                            display: 'flex',
                            flexDirection: 'column',
                            overflow: 'hidden',
                        }}
                    >
                        {isMobile ? (
                            <MobileAppBar />
                        ) : (
                            <Topbar onShortcutsOpen={() => setShortcutsOpen(true)} />
                        )}
                        <LicenseBanner />
                        <Box
                            ref={scrollRef}
                            // The page's landmark: screen readers jump here past the nav.
                            component="main"
                            sx={{
                                flex: 1,
                                overflow: 'auto',
                                position: 'relative',
                                pb: isMobile
                                    ? `calc(${MOBILE_SHELL.bottomNavHeight}px + 48px + env(safe-area-inset-bottom))`
                                    : 0,
                            }}
                        >
                            <ShellScrollContext.Provider value={scrollRef}>
                                <Suspense key={location.pathname} fallback={<BrandedFallback />}>
                                    <Outlet />
                                </Suspense>
                            </ShellScrollContext.Provider>
                            <NavigationCurtain />
                        </Box>
                    </Box>
                    {isMobile && (
                        <>
                            <BottomNav onOpenMore={() => setMoreOpen(true)} />
                            {moreOpen !== null && (
                                <Suspense fallback={null}>
                                    <MoreSheet open={moreOpen} onClose={() => setMoreOpen(false)} />
                                </Suspense>
                            )}
                        </>
                    )}
                    {shortcutsOpen !== null && (
                        <Suspense fallback={null}>
                            <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
                        </Suspense>
                    )}
                    <Toast />
                </Box>
            </PageTitleProvider>
        </ToastProvider>
    );
}

function AdminOnly() {
    const user = useCurrentUser();
    if (user && user.org_role !== 'admin') {
        return (
            <Wrap name="NotFound">
                <NotFound />
            </Wrap>
        );
    }
    return <Outlet />;
}

function Wrap({ name, children }: { name: string; children: React.ReactNode }) {
    return <ErrorBoundary pageName={name}>{children}</ErrorBoundary>;
}

export function App() {
    return (
        <QueryClientProvider client={queryClient}>
            <BrowserRouter>
                <Routes>
                    <Route
                        path="/setup"
                        element={
                            <Wrap name="Setup">
                                <Suspense fallback={<BrandedFallback />}>
                                    <Setup />
                                </Suspense>
                            </Wrap>
                        }
                    />
                    <Route
                        path="/login"
                        element={
                            <Wrap name="Sign in">
                                <Suspense fallback={<BrandedFallback />}>
                                    <Login />
                                </Suspense>
                            </Wrap>
                        }
                    />
                    <Route
                        element={
                            <AuthGate>
                                <DraftGuardProvider>
                                    <AppShell />
                                </DraftGuardProvider>
                            </AuthGate>
                        }
                    >
                        <Route
                            path="/"
                            element={
                                <Wrap name="Dashboard">
                                    <Dashboard />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/scratch-pad"
                            element={
                                <Wrap name="Scratch Pad">
                                    <ScratchPad />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/chat"
                            element={
                                <Wrap name="Chat">
                                    <Chat />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/projects"
                            element={
                                <Wrap name="Projects">
                                    <Projects />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/projects/:id"
                            element={
                                <Wrap name="Project">
                                    <ProjectDetail />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/tasks"
                            element={
                                <Wrap name="Tasks">
                                    <Tasks />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/tasks/new"
                            element={
                                <Wrap name="New Task">
                                    <TaskNew />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/tasks/:id"
                            element={
                                <Wrap name="Task">
                                    <TaskDetail />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/sub-tasks/:id"
                            element={
                                <Wrap name="Sub-task">
                                    <SubTaskDetail />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/projects/:id/guard-rails"
                            element={
                                <Wrap name="Project Guard-rails">
                                    <ProjectGuardrails />
                                </Wrap>
                            }
                        />
                        {/* No-hyphen alias matches the natural form; redirects through the
                                same Navigate the canonical path renders. */}
                        <Route
                            path="/projects/:id/guardrails"
                            element={
                                <Wrap name="Project Guard-rails">
                                    <ProjectGuardrails />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/queue"
                            element={
                                <Wrap name="Queue">
                                    <Queue />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/search"
                            element={
                                <Wrap name="Search">
                                    <Search />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/terminal"
                            element={
                                <Wrap name="Terminal">
                                    <Terminal />
                                </Wrap>
                            }
                        />
                        {/* Must precede `/terminal/:id` — otherwise the
                                param route swallows "standalone" as an id. */}
                        <Route
                            path="/terminal/standalone"
                            element={
                                <Wrap name="Standalone Terminals">
                                    <TerminalStandalone />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/terminal/layout"
                            element={
                                <Wrap name="Terminal Layout">
                                    <TerminalLayout />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/terminal/:id/history"
                            element={
                                <Wrap name="Terminal History">
                                    <TerminalHistory />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/terminal/:id"
                            element={
                                <Wrap name="Terminal Session">
                                    <TerminalSession />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/workflows"
                            element={
                                <Wrap name="Workflows">
                                    <Workflows />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/workflows/:id"
                            element={
                                <Wrap name="Workflow">
                                    <WorkflowBuilder />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/workflows/:id/runs/:runId"
                            element={
                                <Wrap name="Workflow run">
                                    <WorkflowRunDetail />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/agents"
                            element={
                                <Wrap name="Agents">
                                    <Agents />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/agents/mcp-tools"
                            element={
                                <Wrap name="MCP Tools">
                                    <McpTools />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/agents/performance"
                            element={
                                <Wrap name="Fleet performance">
                                    <FleetPerformance />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/agents/marketplace"
                            element={
                                <Wrap name="Marketplace">
                                    <Marketplace />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/agents/marketplace/:id"
                            element={
                                <Wrap name="Marketplace agent">
                                    <MarketplaceAgentDetail />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/agents/marketplace/workflows/:templateId"
                            element={
                                <Wrap name="Marketplace workflow">
                                    <MarketplaceWorkflowDetail />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/agents/marketplace/workflows/published/:publishedId"
                            element={
                                <Wrap name="Marketplace workflow">
                                    <MarketplaceWorkflowDetail />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/agents/:id"
                            element={
                                <Wrap name="Agent">
                                    <AgentDetail />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/agents/:id/runs/:runId"
                            element={
                                <Wrap name="Run">
                                    <AgentRunDetail />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/notifications"
                            element={
                                <Wrap name="Notifications">
                                    <Notifications />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/reminders"
                            element={
                                <Wrap name="Reminders">
                                    <Reminders />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/guardrails"
                            element={
                                <Wrap name="Guard-rails">
                                    <Guardrails />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/settings"
                            element={
                                <Wrap name="Settings">
                                    <Settings />
                                </Wrap>
                            }
                        />
                        {/* Credentials became Admin → Service credentials. */}
                        <Route
                            path="/settings/credentials"
                            element={<Navigate to="/admin/credentials" replace />}
                        />
                        {/* Jira was Admin → Jira; it is personal now (Settings → Jira). */}
                        <Route
                            path="/admin/jira"
                            element={<Navigate to="/settings?tab=jira" replace />}
                        />
                        <Route
                            path="/about"
                            element={
                                <Wrap name="About">
                                    <About />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/runners"
                            element={
                                <Wrap name="Runners">
                                    <Runners />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/runners/connect"
                            element={
                                <Wrap name="RunnerConnect">
                                    <RunnerConnect />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/runners/:id"
                            element={
                                <Wrap name="RunnerDetail">
                                    <RunnerDetail />
                                </Wrap>
                            }
                        />
                        {/* org admins only. A member gets Not found before the page mounts, so no admin-only request fires. */}
                        <Route element={<AdminOnly />}>
                            <Route
                                path="/admin"
                                element={
                                    <Wrap name="Admin">
                                        <AdminLayout />
                                    </Wrap>
                                }
                            >
                                <Route index element={<Navigate to="/admin/org" replace />} />
                                <Route
                                    path="/admin/credentials"
                                    element={
                                        <Wrap name="Credentials">
                                            <Credentials />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/secrets"
                                    element={
                                        <Wrap name="SharedSecrets">
                                            <AdminSettings section="secrets" />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/models"
                                    element={
                                        <Wrap name="ModelRegistry">
                                            <AdminSettings section="models" />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/org"
                                    element={
                                        <Wrap name="OrgSettings">
                                            <AdminOrg />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/license"
                                    element={
                                        <Wrap name="License">
                                            <AdminLicense />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/email"
                                    element={
                                        <Wrap name="Email">
                                            <AdminEmail />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/oauth-apps"
                                    element={
                                        <Wrap name="OAuth apps">
                                            <AdminOAuthApps />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/config-repo"
                                    element={
                                        <Wrap name="Config repo">
                                            <AdminConfigRepo />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/assistant"
                                    element={
                                        <Wrap name="AI Assistant">
                                            <AdminAssistant />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/sso"
                                    element={
                                        <Wrap name="SSO">
                                            <AdminSso />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/users"
                                    element={
                                        <Wrap name="Users">
                                            <AdminUsers />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/teams"
                                    element={
                                        <Wrap name="Teams">
                                            <AdminTeams />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/runners"
                                    element={
                                        <Wrap name="AdminRunners">
                                            <Runners scope="all" />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/audit"
                                    element={
                                        <Wrap name="AuditLog">
                                            <AdminAudit />
                                        </Wrap>
                                    }
                                />
                                <Route
                                    path="/admin/budgets"
                                    element={
                                        <Wrap name="AdminBudgets">
                                            <AdminBudgets />
                                        </Wrap>
                                    }
                                />
                            </Route>
                        </Route>
                        <Route
                            path="/analytics"
                            element={
                                <Wrap name="Analytics">
                                    <AnalyticsPage />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/analytics/project/:projectId"
                            element={
                                <Wrap name="AnalyticsProject">
                                    <AnalyticsProjectPage />
                                </Wrap>
                            }
                        />
                        <Route
                            path="/analytics/task/:taskId"
                            element={
                                <Wrap name="AnalyticsTask">
                                    <AnalyticsTaskPage />
                                </Wrap>
                            }
                        />
                        <Route
                            path="*"
                            element={
                                <Wrap name="NotFound">
                                    <NotFound />
                                </Wrap>
                            }
                        />
                    </Route>
                </Routes>
            </BrowserRouter>
        </QueryClientProvider>
    );
}
