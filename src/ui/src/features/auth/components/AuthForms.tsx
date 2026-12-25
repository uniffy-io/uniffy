import { useState, useEffect } from "react";
import { Code, ConnectError } from "@connectrpc/connect";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { authApi } from "@/features/auth/api/authApi";
import {
  completeSignIn,
  restoreAccount,
  signInResultFrom,
  signInWithPassword,
  type PasswordSignInOutcome,
  type RestoreSecondFactor,
  type SignInResult,
} from "@/features/auth/store/signInThunks";
import { signInInvitationFrom } from "@/features/auth/utils/acceptInviteState";
import {
  accountDeletionNoticeMessage,
  readAccountDeletionNotice,
} from "@/features/auth/utils/accountDeletionNotice";
import { restoreCodeRefusal, restoreRefusalMessage } from "@/features/auth/utils/restoreRefusal";
import { returnPathFrom } from "@/features/auth/utils/returnPath";
import { friendlyErrorMessage, setEnrollmentToken } from "@/config";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { Envelope, IdentificationCard, Info, Lock, User } from "@phosphor-icons/react";
import { AuthInput } from "@/features/auth/components/AuthInput";
import { AuthShell } from "@/features/auth/components/AuthShell";
import { RestoreAccountPrompt } from "@/features/auth/components/RestoreAccountPrompt";
import { LoginMfaStep } from "@/features/mfa";
import { isHostedService, PRIVACY_URL, TERMS_URL } from "@/shared/utils/hostedService";

export function AuthForms() {
  useDocumentTitle("Login");

  const [mode, setMode] = useState<"login" | "register">("login");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [publicRegistrationEnabled, setPublicRegistrationEnabled] = useState<boolean | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const isAuthenticated = useAppSelector((state) => state.auth?.isAuthenticated ?? false);
  const currentOrganizationId = useAppSelector((state) => state.auth?.currentOrganizationId);
  const returnPath = returnPathFrom(location.state);
  // An invitation sent the visitor here, so the form names it and starts from the invited email.
  const invitation = signInInvitationFrom(location.state);

  useEffect(() => {
    let cancelled = false;
    authApi
      .getAuthConfig()
      .then((response) => {
        if (cancelled) return;
        if (response.setupRequired) {
          navigate("/setup", { replace: true });
          return;
        }
        setPublicRegistrationEnabled(response.publicRegistrationEnabled);
        if (!response.publicRegistrationEnabled) setMode("login");
      })
      .catch(() => {
        if (!cancelled) setPublicRegistrationEnabled(true);
      });
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  // A page that sent the visitor here to sign in gets them back; ProtectedRoute still routes an
  // org-less session from there to the welcome page.
  useEffect(() => {
    if (!isAuthenticated) return;
    navigate(returnPath ?? (currentOrganizationId ? "/" : "/welcome"), { replace: true });
  }, [isAuthenticated, currentOrganizationId, navigate, returnPath]);

  const [email, setEmail] = useState(() => invitation?.email ?? "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [mfaChallengeToken, setMfaChallengeToken] = useState<string | null>(null);
  const [pendingDeletion, setPendingDeletion] = useState<{
    restoreToken: string;
    scheduledFor: string | null;
    secondFactorRequired: boolean;
    paidPlanEnded: boolean;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreCodeError, setRestoreCodeError] = useState<string | null>(null);
  const [deletionNotice, setDeletionNotice] = useState(readAccountDeletionNotice);

  const finishSignIn = async (result: SignInResult) => {
    await dispatch(completeSignIn(result)).unwrap();
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const response = await authApi.register({
        email,
        username,
        password,
        fullName: fullName || undefined,
      });
      await finishSignIn(signInResultFrom(response));
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : "Registration failed";
      setError(friendlyErrorMessage(raw) || "Registration failed");
    } finally {
      setLoading(false);
    }
  };

  const continueFrom = (outcome: PasswordSignInOutcome) => {
    if (outcome.kind === "mfa") {
      setMfaChallengeToken(outcome.challengeToken);
    } else if (outcome.kind === "enrollment") {
      setEnrollmentToken(outcome.enrollmentToken);
      navigate("/auth/enroll-mfa", { replace: true, state: { from: returnPath } });
    } else if (outcome.kind === "pending-deletion") {
      setRestoreCodeError(null);
      setPendingDeletion({
        restoreToken: outcome.restoreToken,
        scheduledFor: outcome.scheduledFor,
        secondFactorRequired: outcome.secondFactorRequired,
        paidPlanEnded: outcome.paidPlanEnded,
      });
    }
  };

  const signIn = async () => {
    setLoading(true);
    setError(null);
    try {
      continueFrom(await dispatch(signInWithPassword({ email, password })));
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : "Login failed";
      setError(
        err instanceof ConnectError && err.code === Code.Unauthenticated
          ? "Invalid email or password."
          : friendlyErrorMessage(raw) || "Login failed",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    void signIn();
  };

  // The restore only reactivates the account, so the password the visitor just typed signs in
  // again and the usual MFA and enrollment steps follow.
  const handleRestore = async (secondFactor?: RestoreSecondFactor) => {
    if (!pendingDeletion || restoring) return;
    setRestoring(true);
    setError(null);
    setRestoreCodeError(null);
    try {
      await dispatch(restoreAccount(pendingDeletion.restoreToken, secondFactor));
    } catch (err: unknown) {
      const codeRefusal = restoreCodeRefusal(err);
      if (codeRefusal) {
        setRestoreCodeError(codeRefusal);
        setRestoring(false);
        return;
      }
      setError(restoreRefusalMessage(err));
      setPendingDeletion(null);
      setRestoring(false);
      return;
    }
    toast.success("Your account is restored.");
    setDeletionNotice(null);
    setPendingDeletion(null);
    setRestoring(false);
    await signIn();
  };

  const handleMfaVerified = async (params: SignInResult) => {
    await finishSignIn({ ...params, domainAdminDomains: params.domainAdminDomains ?? [] });
    setMfaChallengeToken(null);
  };

  if (isAuthenticated) return null;

  if (pendingDeletion) {
    return (
      <RestoreAccountPrompt
        scheduledFor={pendingDeletion.scheduledFor}
        secondFactorRequired={pendingDeletion.secondFactorRequired}
        paidPlanEnded={pendingDeletion.paidPlanEnded}
        restoring={restoring}
        codeError={restoreCodeError}
        onRestore={(secondFactor) => void handleRestore(secondFactor)}
        onKeepScheduled={() => setPendingDeletion(null)}
      />
    );
  }

  if (mfaChallengeToken) {
    return (
      <LoginMfaStep
        challengeToken={mfaChallengeToken}
        onVerified={handleMfaVerified}
        onCancel={() => {
          setMfaChallengeToken(null);
          setError(null);
        }}
      />
    );
  }

  return (
    <AuthShell>
      {publicRegistrationEnabled !== false && (
        <div
          className="mb-6 opacity-0"
          style={{ animation: "auth-slide-up 0.5s ease-out 0.2s forwards" }}
        >
          <div className="relative flex bg-muted rounded-lg p-1">
            <div
              className="absolute top-1 bottom-1 rounded-md bg-card shadow-sm border border-border transition-all duration-300 ease-out"
              style={{
                left: mode === "login" ? "4px" : "50%",
                width: "calc(50% - 4px)",
              }}
            />
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
              }}
              className={`relative z-10 flex-1 py-2 text-sm font-medium rounded-md transition-colors duration-200 cursor-pointer ${mode === "login" ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              data-testid="auth-mode-login"
              data-active={mode === "login" ? "true" : "false"}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setError(null);
              }}
              className={`relative z-10 flex-1 py-2 text-sm font-medium rounded-md transition-colors duration-200 cursor-pointer ${mode === "register" ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              data-testid="auth-mode-register"
              data-active={mode === "register" ? "true" : "false"}
            >
              Register
            </button>
          </div>
        </div>
      )}

      {invitation && mode === "login" && (
        <p
          className="mb-5 text-sm text-muted-foreground opacity-0"
          style={{ animation: "auth-slide-up 0.5s ease-out 0.25s forwards" }}
          data-testid="auth-invitation-context"
        >
          Sign in to accept the invitation to{" "}
          <span className="font-medium text-foreground">{invitation.organizationName}</span>.
        </p>
      )}

      {deletionNotice && mode === "login" && (
        <div
          className="mb-5 flex items-start gap-3 rounded-lg border border-border bg-muted/50 p-3.5 text-sm text-foreground"
          style={{ animation: "auth-fade-in 0.2s ease-out" }}
          data-testid="auth-account-deletion-notice"
          role="status"
        >
          <Info size={16} weight="fill" className="mt-0.5 shrink-0 text-muted-foreground" />
          <span>{accountDeletionNoticeMessage(deletionNotice)}</span>
        </div>
      )}

      {error && (
        <div
          className="mb-5 flex items-start gap-3 rounded-lg border border-destructive/20 bg-destructive/5 p-3.5 text-sm text-destructive"
          style={{ animation: "auth-fade-in 0.2s ease-out" }}
          data-testid="auth-error-banner"
          role="alert"
        >
          <svg className="h-4 w-4 mt-0.5 flex-shrink-0" viewBox="0 0 16 16" fill="currentColor">
            <path
              fillRule="evenodd"
              d="M8 15A7 7 0 108 1a7 7 0 000 14zm.75-10.25a.75.75 0 00-1.5 0v4.5a.75.75 0 001.5 0v-4.5zM8 12a1 1 0 100-2 1 1 0 000 2z"
            />
          </svg>
          <span>{error}</span>
        </div>
      )}

      <div className="opacity-0" style={{ animation: "auth-slide-up 0.5s ease-out 0.3s forwards" }}>
        {mode === "register" ? (
          <form onSubmit={handleRegister} className="space-y-4" data-testid="auth-form-register">
            <AuthInput
              id="reg-email"
              label="Email"
              type="email"
              value={email}
              onChange={setEmail}
              required
              icon={Envelope}
              autoFocus
            />
            <AuthInput
              id="reg-username"
              label="Username"
              type="text"
              value={username}
              onChange={setUsername}
              required
              minLength={3}
              icon={User}
            />
            <AuthInput
              id="reg-password"
              label="Password"
              type="password"
              value={password}
              onChange={setPassword}
              required
              minLength={8}
              icon={Lock}
            />
            <AuthInput
              id="reg-fullname"
              label="Full name (optional)"
              type="text"
              value={fullName}
              onChange={setFullName}
              icon={IdentificationCard}
            />

            <button
              type="submit"
              disabled={loading}
              className="auth-btn w-full mt-2 h-11 text-sm font-semibold tracking-wide rounded-lg cursor-pointer transition-colors duration-200"
              data-testid="auth-submit-register"
              data-loading={loading ? "true" : "false"}
            >
              {loading ? (
                <span className="flex items-center justify-center gap-2">
                  <svg
                    className="h-4 w-4"
                    style={{ animation: "auth-spinner 0.8s linear infinite" }}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                  >
                    <path
                      d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"
                      strokeLinecap="round"
                      opacity="0.3"
                    />
                    <path d="M12 2v4" strokeLinecap="round" />
                  </svg>
                  Creating account...
                </span>
              ) : (
                "Create account"
              )}
            </button>
          </form>
        ) : (
          <form onSubmit={handleLogin} className="space-y-4" data-testid="auth-form-login">
            <AuthInput
              id="login-email"
              label="Email"
              type="email"
              value={email}
              onChange={setEmail}
              required
              icon={Envelope}
              autoFocus={!invitation}
            />
            <AuthInput
              id="login-password"
              label="Password"
              type="password"
              value={password}
              onChange={setPassword}
              required
              icon={Lock}
              autoFocus={!!invitation}
            />

            <button
              type="submit"
              disabled={loading}
              className="auth-btn w-full mt-2 h-11 text-sm font-semibold tracking-wide rounded-lg cursor-pointer transition-colors duration-200"
              data-testid="auth-submit-login"
              data-loading={loading ? "true" : "false"}
            >
              {loading ? (
                <span className="flex items-center justify-center gap-2">
                  <svg
                    className="h-4 w-4"
                    style={{ animation: "auth-spinner 0.8s linear infinite" }}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                  >
                    <path
                      d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"
                      strokeLinecap="round"
                      opacity="0.3"
                    />
                    <path d="M12 2v4" strokeLinecap="round" />
                  </svg>
                  Signing in...
                </span>
              ) : (
                "Sign in"
              )}
            </button>
          </form>
        )}
      </div>

      {mode === "login" && (
        <p
          className="mt-4 text-center text-xs text-muted-foreground/80 opacity-0"
          style={{ animation: "auth-slide-up 0.5s ease-out 0.4s forwards" }}
        >
          <Link to="/auth/forgot-password" className="hover:text-foreground underline">
            Forgot your password?
          </Link>
        </p>
      )}

      {isHostedService() && (
        <p
          className="mt-8 text-center text-xs text-subtle-foreground opacity-0"
          style={{ animation: "auth-slide-up 0.5s ease-out 0.5s forwards" }}
        >
          By continuing, you agree to the Uniffy{" "}
          <a
            href={TERMS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground underline"
          >
            Terms of Service
          </a>{" "}
          and{" "}
          <a
            href={PRIVACY_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground underline"
          >
            Privacy Policy
          </a>
          .
        </p>
      )}
    </AuthShell>
  );
}
