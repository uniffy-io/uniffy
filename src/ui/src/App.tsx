import { useEffect, useState } from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { Toaster, toast } from "sonner";
import { WarningCircle, CheckCircle, Warning, Info } from "@phosphor-icons/react";
import { useAppSelector } from "@/app/hooks";
import { rehydrateAuth } from "@/config";
import { useTheme } from "@/config/theme/themeContext";
import { Button } from "@/components/ui/button";
import { ProtectedRoute } from "@/components/auth/ProtectedRoute";
import { AdminRoute } from "@/features/admin/components/AdminRoute";
import { AgentsBuilderRoute } from "@/features/agents/components/AgentsBuilderRoute";
import { PlatformRoute } from "@/features/platform/components/PlatformRoute";
import { MainLayout } from "@/shared/layouts/MainLayout";
import { SpotlightSearch } from "@/features/search/components/SpotlightSearch";
import { ZenModeHandler } from "@/components/layout/ZenModeHandler";
import { TimerShortcutHandler } from "@/features/projects/components/time/TimerShortcutHandler";
import { StreamingProvider } from "@/components/streaming/StreamingProvider";
import { notificationHref } from "@/features/notifications/utils/notificationTarget";
import { FileViewerModal } from "@/features/files/components/viewer/FileViewerModal";
import { RoomViewerModal } from "@/features/rooms/components/detail/RoomViewerModal";
import { UploadTray } from "@/features/files/components/upload/UploadTray";
import { CallProvider } from "@/features/calls/components/CallProvider";
import { CallDock } from "@/features/calls/components/CallDock";
import { UploadBoot } from "@/features/files/components/upload/UploadBoot";
import { ErrorBoundary } from "@/components/feedback/ErrorBoundary";
import { LazyRoute } from "@/components/feedback/LazyRoute";
import { AppErrorFallback } from "@/components/feedback/AppErrorFallback";
import { NotFoundPage } from "@/components/feedback/NotFoundPage";
import { PageLoader } from "@/components/feedback/PageLoader";
import { WrongOrganizationNotice } from "@/features/auth/components/WrongOrganizationNotice";
import { useContentOrganizationResolver } from "@/features/auth/hooks/useContentOrganizationResolver";
import {
  AccessPolicyDialogProvider,
  AccessPolicyDialog,
} from "@/features/permissions/components/AccessPolicyDialog";
import { AccessRequestDialogs } from "@/features/permissions/components/AccessRequestDialogs";
import { MentionStateProvider } from "@/components/mention/MentionStateProvider";
import { loadChatPage } from "@/features/chat/pages/chatPageLoader";
import { lazyImport } from "@/shared/utils/lazyImport";
import {
  loadAgentsPage,
  loadCalendarPage,
  loadDashboard,
  loadFilesPage,
  loadNotesPage,
  loadProjectsPage,
} from "@/app/mainRouteLoaders";
import { LaunchCurtain } from "@/components/orbit/launch/LaunchCurtain";

// Expose toast on window in dev mode for testing
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__toast = toast;
}

// Lazy-loaded page components (route-level code splitting)
// Auth pages
const AuthForms = lazyImport(() => import("@/features/auth/components/AuthForms"), "AuthForms");
const WelcomePage = lazyImport(() => import("@/features/auth/pages/WelcomePage"), "WelcomePage");
const SetupPage = lazyImport(() => import("@/features/auth/pages/SetupPage"), "SetupPage");
const OnboardingPage = lazyImport(
  () => import("@/features/onboarding/pages/OnboardingPage"),
  "OnboardingPage",
);
const AcceptInvitePage = lazyImport(
  () => import("@/features/auth/pages/AcceptInvitePage"),
  "AcceptInvitePage",
);
const ForgotPasswordPage = lazyImport(
  () => import("@/features/auth/pages/ForgotPasswordPage"),
  "ForgotPasswordPage",
);
const ResetPasswordPage = lazyImport(
  () => import("@/features/auth/pages/ResetPasswordPage"),
  "ResetPasswordPage",
);
const EnrollmentPage = lazyImport(
  () => import("@/features/mfa/pages/EnrollmentPage"),
  "EnrollmentPage",
);

// Dashboard
const Dashboard = lazyImport(loadDashboard, "Dashboard");

// Admin
const AdminLayout = lazyImport(() => import("@/features/admin/layouts/AdminLayout"), "AdminLayout");
const MembersPage = lazyImport(() => import("@/features/admin/pages/MembersPage"), "MembersPage");
const AdminPeoplePage = lazyImport(() => import("@/features/admin/pages/PeoplePage"), "PeoplePage");
const AdminTeamsPage = lazyImport(() => import("@/features/admin/pages/TeamsPage"), "TeamsPage");
const AdminGroupsPage = lazyImport(() => import("@/features/admin/pages/GroupsPage"), "GroupsPage");
const DomainAdminsPage = lazyImport(
  () => import("@/features/admin/pages/DomainAdminsPage"),
  "DomainAdminsPage",
);
const PermissionsPage = lazyImport(
  () => import("@/features/admin/pages/PermissionsPage"),
  "PermissionsPage",
);
const SupportAccessPage = lazyImport(
  () => import("@/features/admin/pages/SupportAccessPage"),
  "SupportAccessPage",
);
const EncryptionPage = lazyImport(
  () => import("@/features/admin/pages/EncryptionPage"),
  "EncryptionPage",
);
const EmailPage = lazyImport(() => import("@/features/admin/pages/EmailPage"), "EmailPage");
const SecurityPage = lazyImport(
  () => import("@/features/admin/pages/SecurityPage"),
  "SecurityPage",
);
const OrganizationPage = lazyImport(
  () => import("@/features/admin/pages/OrganizationPage"),
  "OrganizationPage",
);
const AuditLogsPage = lazyImport(
  () => import("@/features/admin/pages/AuditLogsPage"),
  "AuditLogsPage",
);
const AdminAgentsPage = lazyImport(() => import("@/features/admin/pages/AgentsPage"), "AgentsPage");
const StoragePage = lazyImport(() => import("@/features/admin/pages/StoragePage"), "StoragePage");
const BillingPage = lazyImport(() => import("@/features/billing/pages/BillingPage"), "BillingPage");
const CallsAdminPage = lazyImport(() => import("@/features/admin/pages/CallsPage"), "CallsPage");
const ProjectsAdminPage = lazyImport(
  () => import("@/features/admin/pages/ProjectsAdminPage"),
  "ProjectsAdminPage",
);
const ChatAdminPage = lazyImport(() => import("@/features/admin/pages/ChatPage"), "ChatPage");
const CalendarAdminPage = lazyImport(
  () => import("@/features/admin/pages/CalendarPage"),
  "CalendarPage",
);
const IntegrationsPage = lazyImport(
  () => import("@/features/admin/pages/IntegrationsPage"),
  "IntegrationsPage",
);

// Platform (cross-tenant operator surface)
const PlatformLayout = lazyImport(
  () => import("@/features/platform/layouts/PlatformLayout"),
  "PlatformLayout",
);
const PlatformOverviewPage = lazyImport(
  () => import("@/features/platform/pages/PlatformOverviewPage"),
  "PlatformOverviewPage",
);
const PlatformOrganizationsPage = lazyImport(
  () => import("@/features/platform/pages/PlatformOrganizationsPage"),
  "PlatformOrganizationsPage",
);
const PlatformUsersPage = lazyImport(
  () => import("@/features/platform/pages/PlatformUsersPage"),
  "PlatformUsersPage",
);
const PlatformServerSettingsPage = lazyImport(
  () => import("@/features/admin/pages/ServerSettingsPage"),
  "ServerSettingsPage",
);
const PlatformMailPage = lazyImport(
  () => import("@/features/platform/pages/PlatformMailPage"),
  "PlatformMailPage",
);
const PlatformEncryptionPage = lazyImport(
  () => import("@/features/platform/pages/PlatformEncryptionPage"),
  "PlatformEncryptionPage",
);
const PlatformAuditPage = lazyImport(
  () => import("@/features/platform/pages/PlatformAuditPage"),
  "PlatformAuditPage",
);
const PlatformSessionsPage = lazyImport(
  () => import("@/features/platform/pages/PlatformSessionsPage"),
  "PlatformSessionsPage",
);
const PlatformBillingPage = lazyImport(
  () => import("@/features/platform/pages/PlatformBillingPage"),
  "PlatformBillingPage",
);

// Content pages
const NotesPage = lazyImport(loadNotesPage, "NotesPage");
const CalendarPage = lazyImport(loadCalendarPage, "CalendarPage");
const RespondToInvitationPage = lazyImport(
  () => import("@/features/calendar/pages/RespondToInvitationPage"),
  "RespondToInvitationPage",
);
const ConnectCallbackPage = lazyImport(
  () => import("@/features/calendar/pages/ConnectCallbackPage"),
  "ConnectCallbackPage",
);
const FilesPage = lazyImport(loadFilesPage, "FilesPage");
const FiltersPage = lazyImport(() => import("@/features/files/pages/FiltersPage"), "FiltersPage");
const FilesTrashPage = lazyImport(
  () => import("@/features/files/pages/FilesTrashPage"),
  "FilesTrashPage",
);
const RoomsAdminPage = lazyImport(() => import("@/features/rooms/pages/RoomsPage"), "RoomsPage");
const RoomPage = lazyImport(() => import("@/features/rooms/pages/RoomPage"), "RoomPage");
const ProjectsPage = lazyImport(loadProjectsPage, "ProjectsPage");
const PortfolioPage = lazyImport(
  () => import("@/features/projects/pages/PortfolioPage"),
  "PortfolioPage",
);
const MyTimePage = lazyImport(() => import("@/features/projects/pages/MyTimePage"), "MyTimePage");
const ReviewTimePage = lazyImport(
  () => import("@/features/projects/pages/ReviewTimePage"),
  "ReviewTimePage",
);
const ProjectTimePage = lazyImport(
  () => import("@/features/projects/pages/ProjectTimePage"),
  "ProjectTimePage",
);
const ProjectSettingsPage = lazyImport(
  () => import("@/features/projects/pages/ProjectSettingsPage"),
  "ProjectSettingsPage",
);
const AgentsPage = lazyImport(loadAgentsPage, "AgentsPage");
const CallHistoryPage = lazyImport(
  () => import("@/features/calls/pages/CallHistoryPage"),
  "CallHistoryPage",
);
const ChatPage = lazyImport(loadChatPage, "ChatPage");
const UserSettingsPage = lazyImport(
  () => import("@/features/settings/pages/SettingsPage"),
  "SettingsPage",
);
const NotificationsPage = lazyImport(
  () => import("@/features/notifications/pages/NotificationsPage"),
  "NotificationsPage",
);
const LibraryPage = lazyImport(() => import("@/features/library/pages/LibraryPage"), "LibraryPage");
const OrgChartPage = lazyImport(
  () => import("@/features/people/pages/OrgChartPage"),
  "OrgChartPage",
);
const PersonProfilePage = lazyImport(
  () => import("@/features/people/pages/PersonProfilePage"),
  "PersonProfilePage",
);

function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      theme={resolvedTheme}
      position="top-right"
      icons={{
        error: <WarningCircle size={22} weight="fill" />,
        success: <CheckCircle size={22} weight="fill" />,
        warning: <Warning size={22} weight="fill" />,
        info: <Info size={22} weight="fill" />,
      }}
      toastOptions={{
        classNames: {
          toast: "uniffy-toast",
          error: "toast-error",
          success: "toast-success",
          warning: "toast-warning",
          info: "toast-info",
        },
      }}
    />
  );
}

function AuthInitializer({ children }: { children: React.ReactNode }) {
  const [isInitialized, setIsInitialized] = useState(false);
  const [initializationFailed, setInitializationFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const refreshToken = useAppSelector((state) => state.auth?.refreshToken);
  const isRehydrating = useAppSelector((state) => state.auth?.isRehydrating ?? false);

  useEffect(() => {
    const initAuth = async () => {
      try {
        if (refreshToken) await rehydrateAuth();
      } catch {
        setInitializationFailed(true);
      } finally {
        setIsInitialized(true);
      }
    };

    initAuth();
    // Credential rotation must not restart initialization after it succeeds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  if (initializationFailed) {
    return (
      <div
        role="status"
        className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background"
      >
        <p className="text-muted-foreground">
          Can’t reconnect to your session. Check your connection and retry.
        </p>
        <Button
          onClick={() => {
            setInitializationFailed(false);
            setIsInitialized(false);
            setAttempt((value) => value + 1);
          }}
        >
          Retry
        </Button>
      </div>
    );
  }

  // Show loading while initializing auth
  if (!isInitialized || isRehydrating) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <div className="text-muted-foreground">Loading...</div>
      </div>
    );
  }

  return <>{children}</>;
}

// Layout for authentication pages - full bleed, no padding (pages own their own layout)
function AuthLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-background text-foreground">{children}</div>;
}

interface ErrorFallbackProps {
  error: Error;
  reset: () => void;
}

function renderAppErrorFallback(props: ErrorFallbackProps) {
  return <AppErrorFallback {...props} />;
}

/**
 * AdminIndexRedirect - Redirects to the first admin page the user has access to.
 */
function AdminIndexRedirect() {
  const currentOrganizationRole = useAppSelector((state) => state.auth.currentOrganizationRole);
  const isSystemAdmin = useAppSelector((state) => state.auth.user?.isSystemAdmin);

  const isOrgAdmin = ["ADMIN", "OWNER"].includes(currentOrganizationRole ?? "");
  if (isOrgAdmin) {
    return <Navigate to="/admin/members" replace />;
  }

  // Pure platform admin without org admin context belongs on /platform.
  if (isSystemAdmin) {
    return <Navigate to="/platform" replace />;
  }

  return <Navigate to="/" replace />;
}

/**
 * TeamChartRedirect - Gives team URNs a `/route/{id}` shape for urnToPath;
 * the real destination is the org chart filtered to the team.
 */
function TeamChartRedirect() {
  const { teamId } = useParams<{ teamId: string }>();
  return <Navigate to={teamId ? `/people?team=${teamId}` : "/people"} replace />;
}

/** Existing /bookmarks and /tags links land on the merged Library surface. */
function BookmarksRouteRedirect() {
  const location = useLocation();
  return <Navigate to={`/library${location.search}`} replace />;
}

function TagsRouteRedirect() {
  const { slug } = useParams<{ slug?: string }>();
  const location = useLocation();
  return <Navigate to={`/library/tags${slug ? `/${slug}` : ""}${location.search}`} replace />;
}

/**
 * PushNotificationRedirect - Landing route for web-push clicks.
 * The service worker cannot map a URN to a route, so it sends the notification
 * fields here and the shared resolver picks the destination. The click can land
 * in a tab of another organization, so the source is resolved to its own first.
 */
function PushNotificationRedirect() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const sourceUrn = searchParams.get("urn") ?? "";
  const { match, status } = useContentOrganizationResolver(sourceUrn || null, true);

  const rawMeta = searchParams.get("meta");
  let metadata: Record<string, string> = {};
  if (rawMeta) {
    try {
      metadata = JSON.parse(rawMeta) as Record<string, string>;
    } catch {
      metadata = {};
    }
  }

  const path =
    notificationHref({
      notificationType: Number(searchParams.get("type") ?? 0),
      sourceUrn,
      metadata,
    }) ?? "/notifications";

  if (status === "resolving") {
    return (
      <MainLayout>
        <PageLoader />
      </MainLayout>
    );
  }
  if (match) {
    return (
      <MainLayout>
        <WrongOrganizationNotice
          urn={sourceUrn}
          organization={match}
          path={path}
          onDismiss={() => navigate("/notifications", { replace: true })}
        />
      </MainLayout>
    );
  }
  return <Navigate to={path} replace />;
}

export function App() {
  return (
    <AuthInitializer>
      <ErrorBoundary fallback={renderAppErrorFallback}>
        <BrowserRouter>
          {/* Global Spotlight Search - available on all pages */}
          <SpotlightSearch />
          {/* Global File Viewer Modal - can be opened from search without navigating */}
          <FileViewerModal />
          {/* Global Room Viewer Modal - room mentions and search hits open in place */}
          <RoomViewerModal />
          {/* Global Zen Mode handler - toggles distraction-free mode */}
          <ZenModeHandler />
          {/* Global timer shortcut - pause, resume or start on the open task */}
          <TimerShortcutHandler />
          {/* Global streaming connections (notifications, chat, presence) - mounts once, hooks no-op when unauthenticated */}
          <StreamingProvider />
          {/* Global toast notifications */}
          <ThemedToaster />
          {/* Onboarding hand-off: the portal from the entry flow into the app outlives the route change. */}
          <LaunchCurtain />
          {/* Global upload engine boot (mirror + reload recovery) and the floating transfers tray.
                        Mounted outside Routes so uploads survive navigation across every domain. */}
          <UploadBoot />
          <UploadTray />

          <CallProvider>
            {/* Global call chrome: bottom strip, ringing toasts, pre-join, room audio.
                        Inside the router because the strip navigates back to the call channel. */}
            <CallDock />

            <AccessPolicyDialogProvider>
              <AccessPolicyDialog />
              <AccessRequestDialogs />

              {/*
               * MentionStateProvider sits above the router so every route
               * (including layout-bypassing surfaces like chat) gets live
               * mention chip state and the user's mentionDisplay setting.
               * Mounting once at the top also avoids cache thrash on
               * navigation.
               */}
              <MentionStateProvider>
                <Routes>
                  <Route
                    path="/auth"
                    element={
                      <AuthLayout>
                        <LazyRoute>
                          <AuthForms />
                        </LazyRoute>
                      </AuthLayout>
                    }
                  />

                  <Route
                    path="/auth/accept-invite"
                    element={
                      <AuthLayout>
                        <LazyRoute>
                          <AcceptInvitePage />
                        </LazyRoute>
                      </AuthLayout>
                    }
                  />

                  <Route
                    path="/auth/forgot-password"
                    element={
                      <AuthLayout>
                        <LazyRoute>
                          <ForgotPasswordPage />
                        </LazyRoute>
                      </AuthLayout>
                    }
                  />

                  <Route
                    path="/auth/reset-password"
                    element={
                      <AuthLayout>
                        <LazyRoute>
                          <ResetPasswordPage />
                        </LazyRoute>
                      </AuthLayout>
                    }
                  />

                  <Route
                    path="/auth/enroll-mfa"
                    element={
                      <AuthLayout>
                        <LazyRoute>
                          <EnrollmentPage />
                        </LazyRoute>
                      </AuthLayout>
                    }
                  />

                  <Route
                    path="/welcome"
                    element={
                      <AuthLayout>
                        <LazyRoute>
                          <WelcomePage />
                        </LazyRoute>
                      </AuthLayout>
                    }
                  />

                  <Route path="/select-org" element={<Navigate to="/welcome" replace />} />

                  <Route
                    path="/onboarding"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <OnboardingPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/setup"
                    element={
                      <AuthLayout>
                        <LazyRoute>
                          <SetupPage />
                        </LazyRoute>
                      </AuthLayout>
                    }
                  />

                  {/* Admin Routes - Unified for org admins and system admins */}
                  <Route
                    path="/admin"
                    element={
                      <AdminRoute>
                        <LazyRoute>
                          <AdminLayout />
                        </LazyRoute>
                      </AdminRoute>
                    }
                  >
                    <Route index element={<AdminIndexRedirect />} />

                    {/* Organization Admin Pages */}
                    <Route
                      path="organization"
                      element={
                        <LazyRoute>
                          <OrganizationPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="members"
                      element={
                        <LazyRoute>
                          <MembersPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="people"
                      element={
                        <LazyRoute>
                          <AdminPeoplePage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="teams"
                      element={
                        <LazyRoute>
                          <AdminTeamsPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="groups"
                      element={
                        <LazyRoute>
                          <AdminGroupsPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="domain-admins"
                      element={
                        <LazyRoute>
                          <DomainAdminsPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="permissions"
                      element={
                        <LazyRoute>
                          <PermissionsPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="support-access"
                      element={
                        <LazyRoute>
                          <SupportAccessPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="security"
                      element={
                        <LazyRoute>
                          <SecurityPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="encryption"
                      element={
                        <LazyRoute>
                          <EncryptionPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="email"
                      element={
                        <LazyRoute>
                          <EmailPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="calls"
                      element={
                        <LazyRoute>
                          <CallsAdminPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="projects"
                      element={
                        <LazyRoute>
                          <ProjectsAdminPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="chat"
                      element={
                        <LazyRoute>
                          <ChatAdminPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="calendar"
                      element={
                        <LazyRoute>
                          <CalendarAdminPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="audit-logs"
                      element={
                        <LazyRoute>
                          <AuditLogsPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="agents"
                      element={
                        <LazyRoute>
                          <AdminAgentsPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="integrations"
                      element={
                        <LazyRoute>
                          <IntegrationsPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="rooms"
                      element={
                        <LazyRoute>
                          <RoomsAdminPage />
                        </LazyRoute>
                      }
                    />

                    {/* Storage Management */}
                    <Route
                      path="storage"
                      element={
                        <LazyRoute>
                          <StoragePage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="billing"
                      element={
                        <LazyRoute>
                          <BillingPage />
                        </LazyRoute>
                      }
                    />

                    {/* Legacy redirects to the platform surface */}
                    <Route
                      path="organizations"
                      element={<Navigate to="/platform/organizations" replace />}
                    />
                    <Route path="users" element={<Navigate to="/platform/users" replace />} />
                    <Route
                      path="server-settings"
                      element={<Navigate to="/platform/server-settings" replace />}
                    />
                    <Route
                      path="settings"
                      element={<Navigate to="/platform/server-settings" replace />}
                    />

                    {/* 404 for admin */}
                    <Route
                      path="*"
                      element={<NotFoundPage compact heading="Admin Page Not Found" />}
                    />
                  </Route>

                  {/* Platform Routes - Cross-tenant operator surface (system admins only) */}
                  <Route
                    path="/platform"
                    element={
                      <PlatformRoute>
                        <LazyRoute>
                          <PlatformLayout />
                        </LazyRoute>
                      </PlatformRoute>
                    }
                  >
                    <Route
                      index
                      element={
                        <LazyRoute>
                          <PlatformOverviewPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="organizations"
                      element={
                        <LazyRoute>
                          <PlatformOrganizationsPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="billing"
                      element={
                        <LazyRoute>
                          <PlatformBillingPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="users"
                      element={
                        <LazyRoute>
                          <PlatformUsersPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="sessions"
                      element={
                        <LazyRoute>
                          <PlatformSessionsPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="mail"
                      element={
                        <LazyRoute>
                          <PlatformMailPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="encryption"
                      element={
                        <LazyRoute>
                          <PlatformEncryptionPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="audit"
                      element={
                        <LazyRoute>
                          <PlatformAuditPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="server-settings"
                      element={
                        <LazyRoute>
                          <PlatformServerSettingsPage />
                        </LazyRoute>
                      }
                    />
                    <Route
                      path="*"
                      element={<NotFoundPage compact heading="Platform Page Not Found" />}
                    />
                  </Route>

                  <Route
                    path="/"
                    element={
                      <ProtectedRoute>
                        <MainLayout>
                          <LazyRoute>
                            <Dashboard />
                          </LazyRoute>
                        </MainLayout>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/calendar"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <CalendarPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/calendar/respond"
                    element={
                      <LazyRoute>
                        <RespondToInvitationPage />
                      </LazyRoute>
                    }
                  />

                  <Route
                    path="/calendar/connect/callback"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ConnectCallbackPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/calendar/:eventId"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <CalendarPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/notes"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <NotesPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route path="/notes/graph" element={<Navigate to="/library/graph" replace />} />

                  <Route
                    path="/notes/tags"
                    element={<Navigate to="/library/tags?domain=note" replace />}
                  />

                  <Route
                    path="/notes/:noteId"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <NotesPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  {/* Files routes */}
                  <Route
                    path="/files"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <FilesPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/files/:fileId"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <FilesPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/files/filters"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <FiltersPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/files/tags"
                    element={<Navigate to="/library/tags?domain=file" replace />}
                  />

                  <Route
                    path="/files/trash"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <FilesTrashPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  {/* Room detail - the target of every room URN link */}
                  <Route
                    path="/rooms/:roomId"
                    element={
                      <ProtectedRoute>
                        <MainLayout>
                          <LazyRoute>
                            <RoomPage />
                          </LazyRoute>
                        </MainLayout>
                      </ProtectedRoute>
                    }
                  />

                  {/* Portfolio */}
                  <Route
                    path="/portfolio"
                    element={
                      <ProtectedRoute>
                        <MainLayout>
                          <LazyRoute>
                            <PortfolioPage />
                          </LazyRoute>
                        </MainLayout>
                      </ProtectedRoute>
                    }
                  />

                  {/* Projects routes */}
                  <Route
                    path="/projects/task/:taskId"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ProjectsPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/projects/task/:taskId/page"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ProjectsPage fullPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/projects/:projectId/time"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ProjectTimePage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/projects/:projectId/settings"
                    element={
                      <ProtectedRoute>
                        <MainLayout>
                          <LazyRoute>
                            <ProjectSettingsPage />
                          </LazyRoute>
                        </MainLayout>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/projects"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ProjectsPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/projects/time"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <MyTimePage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/projects/time/review/:userId"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ReviewTimePage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/projects/:projectId"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ProjectsPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/projects/:projectId/tasks/:taskId"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ProjectsPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/calls/:callId?"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <CallHistoryPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />
                  {/* Chat routes */}
                  <Route
                    path="/chat/:channelId?"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ChatPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/chat/unreads"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ChatPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/chat/threads"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ChatPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  <Route
                    path="/chat/drafts"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <ChatPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  {/* Agents builder routes (org admins + AGENTS domain admins) */}
                  <Route
                    path="/agents"
                    element={
                      <AgentsBuilderRoute>
                        <LazyRoute>
                          <AgentsPage />
                        </LazyRoute>
                      </AgentsBuilderRoute>
                    }
                  />

                  <Route
                    path="/agents/:tab"
                    element={
                      <AgentsBuilderRoute>
                        <LazyRoute>
                          <AgentsPage />
                        </LazyRoute>
                      </AgentsBuilderRoute>
                    }
                  />

                  <Route
                    path="/agents/:tab/:subId"
                    element={
                      <AgentsBuilderRoute>
                        <LazyRoute>
                          <AgentsPage />
                        </LazyRoute>
                      </AgentsBuilderRoute>
                    }
                  />

                  <Route
                    path="/agents/:tab/:subId/:panel"
                    element={
                      <AgentsBuilderRoute>
                        <LazyRoute>
                          <AgentsPage />
                        </LazyRoute>
                      </AgentsBuilderRoute>
                    }
                  />

                  {/* Notifications full page */}
                  <Route
                    path="/notifications"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <NotificationsPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  {/* Web-push click target; resolves to the content route */}
                  <Route
                    path="/n"
                    element={
                      <ProtectedRoute>
                        <PushNotificationRedirect />
                      </ProtectedRoute>
                    }
                  />

                  {/* Library: private bookmarks + the shared tag taxonomy in one surface */}
                  <Route
                    path="/library"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <LibraryPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/library/tags"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <LibraryPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/library/tags/:slug"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <LibraryPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/library/graph"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <LibraryPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />
                  <Route path="/bookmarks" element={<BookmarksRouteRedirect />} />
                  <Route path="/tags" element={<TagsRouteRedirect />} />
                  <Route path="/tags/:slug" element={<TagsRouteRedirect />} />

                  {/* People = the org chart; the redirect must precede /people/:userId */}
                  <Route
                    path="/people"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <OrgChartPage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />
                  <Route path="/people/chart" element={<Navigate to="/people" replace />} />
                  <Route path="/people/teams/:teamId" element={<TeamChartRedirect />} />
                  <Route
                    path="/people/:userId"
                    element={
                      <ProtectedRoute>
                        <LazyRoute>
                          <PersonProfilePage />
                        </LazyRoute>
                      </ProtectedRoute>
                    }
                  />

                  {/* User settings (personal preferences only) */}
                  <Route
                    path="/settings"
                    element={
                      <ProtectedRoute>
                        <MainLayout>
                          <LazyRoute>
                            <UserSettingsPage />
                          </LazyRoute>
                        </MainLayout>
                      </ProtectedRoute>
                    }
                  />

                  {/* Redirect old routes */}
                  <Route path="/preferences" element={<Navigate to="/settings" replace />} />
                  <Route path="/organization" element={<Navigate to="/admin/members" replace />} />

                  {/* Fallback for 404s */}
                  <Route path="*" element={<NotFoundPage />} />
                </Routes>
              </MentionStateProvider>
            </AccessPolicyDialogProvider>
          </CallProvider>
        </BrowserRouter>
      </ErrorBoundary>
    </AuthInitializer>
  );
}
