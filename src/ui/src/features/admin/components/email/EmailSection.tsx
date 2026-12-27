import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useAppSelector } from "@/app/hooks";
import { mailApi } from "@/features/admin/api/mailApi";
import { StatusPill } from "@/components/ui/status-pill";
import { SettingsFooter } from "@/components/ui/settings";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { TabStrip } from "@/components/ui/tabs";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { cn } from "@/shared/utils/cn";
import { friendlyErrorMessage } from "@/config";
import { formatRelativeTime } from "@/shared/utils/dateFormatting";
import type { OrgMailConfigView } from "@uniffy/proto/mail/v1/mail_pb";

type Tab = "configuration" | "test";

const EMAIL_TABS: { value: Tab; label: string }[] = [
  { value: "configuration", label: "Configuration" },
  { value: "test", label: "Send test" },
];

interface ConfigDraft {
  fromAddress: string;
  fromName: string;
  replyTo: string;
  smtpHost: string;
  smtpPort: string;
  smtpUsername: string;
  smtpPassword: string;
  smtpUseTls: boolean;
  rateLimitPerMin: string;
}

const EMPTY_DRAFT: ConfigDraft = {
  fromAddress: "",
  fromName: "Uniffy",
  replyTo: "",
  smtpHost: "",
  smtpPort: "587",
  smtpUsername: "",
  smtpPassword: "",
  smtpUseTls: true,
  rateLimitPerMin: "100",
};

function draftFromConfig(config: OrgMailConfigView | undefined): ConfigDraft {
  if (!config) return { ...EMPTY_DRAFT };
  return {
    fromAddress: config.fromAddress || "",
    fromName: config.fromName || "Uniffy",
    replyTo: config.replyTo || "",
    smtpHost: config.smtpHost || "",
    smtpPort: String(config.smtpPort || 587),
    smtpUsername: config.smtpUsername || "",
    smtpPassword: "",
    smtpUseTls: config.smtpUseTls,
    rateLimitPerMin: String(config.rateLimitPerMin || 100),
  };
}

export function EmailSection() {
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const role = useAppSelector((state) => state.auth.currentOrganizationRole);
  const isAdmin = role === "OWNER" || role === "ADMIN";

  const [tab, setTab] = useState<Tab>("configuration");
  const [config, setConfig] = useState<OrgMailConfigView | null>(null);
  const [draft, setDraft] = useState<ConfigDraft>(EMPTY_DRAFT);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [testRecipient, setTestRecipient] = useState("");
  const [testSending, setTestSending] = useState(false);
  const [lastTestOutcome, setLastTestOutcome] = useState<
    { ok: true; messageId?: string } | { ok: false; error: string } | null
  >(null);

  const reload = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    try {
      const response = await mailApi.getMailConfig({ organizationId });
      setConfig(response.config ?? null);
      setDraft(draftFromConfig(response.config));
    } catch (err) {
      const friendly = friendlyErrorMessage((err as Error).message);
      if (friendly) toast.error(friendly);
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount; reload raises the loading flag before awaiting the API
    void reload();
  }, [reload]);

  const effectiveSource = config?.effectiveSource ?? "env";
  const hasOrgConfig = config?.hasOrgConfig ?? false;
  const passwordSet = config?.smtpPasswordSet ?? false;

  const handleSave = async () => {
    if (!organizationId) return;
    if (!draft.fromAddress.trim() || !draft.smtpHost.trim()) {
      toast.error("From address and SMTP host are required");
      return;
    }
    setSaving(true);
    try {
      await mailApi.updateMailConfig({
        organizationId,
        fromAddress: draft.fromAddress.trim(),
        fromName: draft.fromName.trim() || "Uniffy",
        replyTo: draft.replyTo.trim(),
        smtpHost: draft.smtpHost.trim(),
        smtpPort: Number.parseInt(draft.smtpPort, 10) || 587,
        smtpUsername: draft.smtpUsername,
        smtpPassword: draft.smtpPassword,
        smtpUseTls: draft.smtpUseTls,
        rateLimitPerMin: Number.parseInt(draft.rateLimitPerMin, 10) || 100,
      });
      await reload();
      toast.success("Mail configuration saved");
    } catch (err) {
      const friendly = friendlyErrorMessage((err as Error).message);
      if (friendly) toast.error(friendly);
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    if (!organizationId) return;
    setClearing(true);
    try {
      await mailApi.clearMailConfig({ organizationId });
      toast.success("Mail configuration cleared. The system default is now active.");
      setConfirmClearOpen(false);
      await reload();
    } catch (err) {
      const friendly = friendlyErrorMessage((err as Error).message);
      if (friendly) toast.error(friendly);
    } finally {
      setClearing(false);
    }
  };

  const handleSendTest = async () => {
    if (!organizationId || !testRecipient.trim()) return;
    setTestSending(true);
    setLastTestOutcome(null);
    try {
      const response = await mailApi.sendTestMail({
        organizationId,
        recipientEmail: testRecipient.trim(),
      });
      if (response.success) {
        setLastTestOutcome({ ok: true, messageId: response.providerMessageId });
        toast.success(`Test email sent to ${testRecipient.trim()}`);
      } else {
        setLastTestOutcome({ ok: false, error: response.error || "Unknown error" });
        toast.error(response.error || "Test send failed");
      }
      await reload();
    } catch (err) {
      const message = (err as Error).message;
      const friendly = friendlyErrorMessage(message) || message;
      setLastTestOutcome({ ok: false, error: friendly });
      if (friendly) toast.error(friendly);
    } finally {
      setTestSending(false);
    }
  };

  const lastTestSummary = useMemo(() => {
    if (!config?.lastTestAt) return null;
    const ts = new Date(Number(config.lastTestAt.seconds) * 1000);
    return {
      relative: formatRelativeTime(ts.toISOString()),
      status: config.lastTestStatus || "unknown",
      error: config.lastTestError,
    };
  }, [config]);

  if (!isAdmin) {
    return (
      <PageContainer>
        <PageHeader title="Email" />
        <Notice tone="neutral">Only owners and admins can manage email.</Notice>
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader title="Email">
        <SourceBadge source={effectiveSource} hasOrgConfig={hasOrgConfig} />
      </PageHeader>

      <TabStrip ariaLabel="Email" items={EMAIL_TABS} value={tab} onChange={setTab} />

      {tab === "configuration" ? (
        <ConfigurationTab
          draft={draft}
          setDraft={setDraft}
          onSave={handleSave}
          onClear={() => setConfirmClearOpen(true)}
          saving={saving}
          loading={loading}
          hasOrgConfig={hasOrgConfig}
          passwordSet={passwordSet}
        />
      ) : (
        <SendTestTab
          recipient={testRecipient}
          setRecipient={setTestRecipient}
          onSend={handleSendTest}
          sending={testSending}
          lastOutcome={lastTestOutcome}
          lastTestSummary={lastTestSummary}
        />
      )}

      <ConfirmDialog
        isOpen={confirmClearOpen}
        title="Clear mail configuration?"
        message="The organization will fall back to the system default mail settings. Any saved SMTP credentials are deleted."
        confirmLabel="Clear"
        cancelLabel="Cancel"
        onConfirm={handleClear}
        onClose={() => setConfirmClearOpen(false)}
        variant="danger"
        loading={clearing}
      />
    </PageContainer>
  );
}

function SourceBadge({ source, hasOrgConfig }: { source: string; hasOrgConfig: boolean }) {
  const isOrg = source === "org" && hasOrgConfig;
  return (
    <StatusPill tone={isOrg ? "success" : "default"}>
      {isOrg ? "Own config" : "Server default"}
    </StatusPill>
  );
}

interface ConfigurationTabProps {
  draft: ConfigDraft;
  setDraft: (next: ConfigDraft | ((prev: ConfigDraft) => ConfigDraft)) => void;
  onSave: () => void;
  onClear: () => void;
  saving: boolean;
  loading: boolean;
  hasOrgConfig: boolean;
  passwordSet: boolean;
}

function ConfigurationTab({
  draft,
  setDraft,
  onSave,
  onClear,
  saving,
  loading,
  hasOrgConfig,
  passwordSet,
}: ConfigurationTabProps) {
  const update = <K extends keyof ConfigDraft>(key: K, value: ConfigDraft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  return (
    <div className="space-y-6">
      <Card tone="surface" className="grid grid-cols-1 gap-4 p-4 md:grid-cols-2 md:p-5">
        <Field label="From address" required>
          <Input
            type="email"
            value={draft.fromAddress}
            onChange={(e) => update("fromAddress", e.target.value)}
            placeholder="no-reply@acme.com"
            disabled={loading}
          />
        </Field>
        <Field label="From name">
          <Input
            type="text"
            value={draft.fromName}
            onChange={(e) => update("fromName", e.target.value)}
            placeholder="Uniffy"
            disabled={loading}
          />
        </Field>
        <Field label="Reply-To" className="md:col-span-2">
          <Input
            type="email"
            value={draft.replyTo}
            onChange={(e) => update("replyTo", e.target.value)}
            placeholder="support@acme.com"
            disabled={loading}
          />
        </Field>
        <Field label="SMTP host" required>
          <Input
            type="text"
            value={draft.smtpHost}
            onChange={(e) => update("smtpHost", e.target.value)}
            placeholder="smtp.resend.com"
            disabled={loading}
          />
        </Field>
        <Field label="SMTP port">
          <NumberInput
            value={draft.smtpPort}
            onChange={(e) => update("smtpPort", e.target.value)}
            placeholder="587"
            min={1}
            max={65535}
            disabled={loading}
          />
        </Field>
        <Field label="SMTP username">
          <Input
            type="text"
            value={draft.smtpUsername}
            onChange={(e) => update("smtpUsername", e.target.value)}
            placeholder="resend"
            disabled={loading}
          />
        </Field>
        <Field label="SMTP password">
          <Input
            type="password"
            value={draft.smtpPassword}
            onChange={(e) => update("smtpPassword", e.target.value)}
            placeholder={passwordSet ? "Leave blank to keep current" : "Paste API key or password"}
            autoComplete="new-password"
            disabled={loading}
          />
        </Field>
        <Field label="Rate limit (per minute)">
          <NumberInput
            value={draft.rateLimitPerMin}
            onChange={(e) => update("rateLimitPerMin", e.target.value)}
            min={1}
            disabled={loading}
          />
        </Field>
        <div className="md:col-span-2">
          <Checkbox
            label="Use TLS (STARTTLS on port 587, implicit TLS on port 465)"
            checked={draft.smtpUseTls}
            onChange={(e) => update("smtpUseTls", e.target.checked)}
            disabled={loading}
          />
        </div>
      </Card>

      <SettingsFooter onSave={onSave} saving={saving} disabled={loading}>
        {hasOrgConfig && (
          <Button variant="ghost" size="md" onClick={onClear} disabled={loading || saving}>
            Clear configuration
          </Button>
        )}
      </SettingsFooter>
    </div>
  );
}

interface SendTestTabProps {
  recipient: string;
  setRecipient: (v: string) => void;
  onSend: () => void;
  sending: boolean;
  lastOutcome: { ok: true; messageId?: string } | { ok: false; error: string } | null;
  lastTestSummary: { relative: string; status: string; error?: string } | null;
}

function SendTestTab({
  recipient,
  setRecipient,
  onSend,
  sending,
  lastOutcome,
  lastTestSummary,
}: SendTestTabProps) {
  return (
    <div className="space-y-6">
      <Card tone="surface" className="flex flex-col gap-3 p-4 sm:flex-row sm:items-end md:p-5">
        <Field label="Recipient" className="flex-1">
          <Input
            type="email"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            placeholder="you@example.com"
          />
        </Field>
        <Button
          size="lg"
          onClick={onSend}
          loading={sending}
          disabled={!recipient.trim() || sending}
        >
          Send test email
        </Button>
      </Card>

      {lastOutcome &&
        (lastOutcome.ok ? (
          <Notice tone="success" title="Test email sent">
            {lastOutcome.messageId && (
              <>
                Provider message id: <code>{lastOutcome.messageId}</code>
              </>
            )}
          </Notice>
        ) : (
          <Notice tone="danger" title="Test email failed">
            {lastOutcome.error}
          </Notice>
        ))}

      {lastTestSummary && (
        <p className="text-sm text-muted-foreground">
          Last test {lastTestSummary.relative}: {lastTestSummary.status}
          {lastTestSummary.error && `. ${lastTestSummary.error}`}
        </p>
      )}
    </div>
  );
}

function Field({
  label,
  required,
  children,
  className,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("flex flex-col gap-1.5", className)}>
      <span className="text-sm text-muted-foreground">
        {label}
        {required && <span className="text-red-500 ml-0.5">*</span>}
      </span>
      {children}
    </label>
  );
}
