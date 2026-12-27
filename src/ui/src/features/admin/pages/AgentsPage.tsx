import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Trash } from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { StatusPill } from "@/components/ui/status-pill";
import { Card } from "@/components/ui/card";
import {
  SettingGroup,
  SettingRow,
  SettingGroupSkeleton,
  SettingsFooter,
} from "@/components/ui/settings";
import { TabStrip } from "@/components/ui/tabs";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select } from "@/components/ui/select";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import {
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableLoading,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/shared/utils/cn";
import {
  fetchRuntimeSettings,
  saveRuntimeSettings,
  type RuntimeSettingsPlain,
} from "@/features/admin/store/agentRuntimeSettingsThunks";
import {
  selectRuntimeSettings,
  selectRuntimeSettingsLoading,
  selectRuntimeSettingsSaving,
} from "@/features/admin/store/agentRuntimeSettingsSlice";
import {
  fetchProviderKeys,
  fetchAvailableModels,
} from "@/features/agents/store/agentProvidersThunks";
import {
  selectProviderKeys,
  selectAvailableModels,
} from "@/features/agents/store/agentProvidersSlice";
import { ConfigView } from "@/features/agents/components/views/ConfigView";
import { UsageView } from "@/features/agents/components/views/UsageView";
import { UsageScope } from "@uniffy/proto/agents/v1/runtime_pb";
import {
  COMMON_CURRENCIES,
  currencySymbol,
  formatCurrency,
} from "@/shared/utils/currencyFormatting";
import { fetchChatPolicy, updateChatPolicyThunk } from "@/features/chat/store/chatThunks";
import { selectOrgChatPolicy } from "@/features/chat/store/chatChannelsSlice";
import {
  fetchOrgBudget,
  updateOrgBudget,
  fetchCurrentSpend,
  fetchRateLimits,
  upsertRateLimit,
  deleteRateLimit,
  fetchCurrencyRates,
  upsertCurrencyRate,
  deleteCurrencyRate,
  fetchDisplayCurrency,
  setDisplayCurrency,
} from "@/features/admin/store/agentsGovernanceThunks";
import type { RateLimitState } from "@/features/admin/store/agentsGovernanceSlice";
import { SkillMetricsPanel } from "@/features/agents/components/skills/SkillMetricsPanel";

type TabId =
  | "general"
  | "runtime"
  | "keys"
  | "usage"
  | "budget"
  | "rate-limits"
  | "currencies"
  | "skills";

const TABS: { value: TabId; label: string }[] = [
  { value: "general", label: "General" },
  { value: "runtime", label: "Runtime" },
  { value: "keys", label: "Keys" },
  { value: "usage", label: "Usage" },
  { value: "budget", label: "Budget" },
  { value: "rate-limits", label: "Rate limits" },
  { value: "currencies", label: "Currencies" },
  { value: "skills", label: "Skills" },
];

const RATE_LIMIT_LABELS: Record<number, string> = {
  1: "Agent messages (per user)",
  2: "Agent messages (per org)",
  3: "Agent messages (per agent / user)",
  4: "Image generation (per user)",
  5: "Image generation (per org)",
};

export function AgentsPage() {
  useDocumentTitle("Agents");
  // The tab lives in the URL so other surfaces can deep-link a tab, e.g. the
  // builder's missing-key notice pointing straight at Keys.
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const activeTab: TabId = TABS.some((t) => t.value === tabParam) ? (tabParam as TabId) : "general";

  const setActiveTab = (id: TabId) => {
    const next = new URLSearchParams(searchParams);
    if (id === "general") {
      next.delete("tab");
    } else {
      next.set("tab", id);
    }
    setSearchParams(next, { replace: true });
  };

  return (
    // The keys tab hosts its own scroll regions, so on desktop the page becomes
    // a fixed-height column (viewport minus the admin header and gutters) and
    // the tab body takes whatever is left. Every other tab scrolls with the page.
    <PageContainer
      className={cn(activeTab === "keys" && "pb-0 md:flex md:h-[calc(100dvh-6rem)] md:flex-col")}
    >
      <PageHeader title="Agents" />

      <TabStrip ariaLabel="Agents" items={TABS} value={activeTab} onChange={setActiveTab} />

      {activeTab === "general" && <GeneralTab />}
      {activeTab === "runtime" && <RuntimeTab />}
      {activeTab === "keys" && (
        <Card
          tone="surface"
          className="h-[70vh] min-h-[560px] overflow-hidden md:h-auto md:min-h-0 md:flex-1"
        >
          <ConfigView embedded />
        </Card>
      )}
      {activeTab === "usage" && <UsageView scope={UsageScope.ORGANIZATION} />}
      {activeTab === "budget" && <BudgetTab />}
      {activeTab === "rate-limits" && <RateLimitsTab />}
      {activeTab === "currencies" && <CurrenciesTab />}
      {activeTab === "skills" && <SkillsMetricsTab />}
    </PageContainer>
  );
}

function SkillsMetricsTab() {
  return (
    <Card tone="surface" className="p-4 md:p-5" data-testid="admin-skill-metrics">
      <SkillMetricsPanel tone="card" testId="admin-skill-metrics-panel" />
    </Card>
  );
}

function GeneralTab() {
  const dispatch = useAppDispatch();
  const organizationId = useAppSelector((s) => s.auth.currentOrganizationId);
  const orgPolicy = useAppSelector(selectOrgChatPolicy);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (organizationId) {
      dispatch(fetchChatPolicy());
    }
  }, [dispatch, organizationId]);

  const loading = orgPolicy === null;
  const agentsEnabled = orgPolicy?.agentsEnabled ?? true;

  const handleToggleAgents = async (next: boolean) => {
    if (!orgPolicy || saving) return;
    setSaving(true);
    try {
      await dispatch(updateChatPolicyThunk({ ...orgPolicy, agentsEnabled: next })).unwrap();
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingGroup>
      <SettingRow
        title="Agents in chat"
        description="When off, agents are hidden from chat pickers and do not respond."
      >
        <ToggleSwitch
          ariaLabel="Agents in chat"
          enabled={agentsEnabled}
          onChange={handleToggleAgents}
          disabled={loading || saving || !organizationId}
        />
      </SettingRow>
    </SettingGroup>
  );
}

// Empty = no ceiling; the backend clamps only when a tier is set.
const IMAGE_RESOLUTION_OPTIONS = [
  { value: "", label: "No limit" },
  { value: "1K", label: "1K" },
  { value: "2K", label: "2K" },
  { value: "4K", label: "4K" },
];

const IMAGE_QUALITY_OPTIONS = [
  { value: "", label: "No limit" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Maximum" },
];

function RuntimeTab() {
  const dispatch = useAppDispatch();
  const orgId = useAppSelector((s) => s.auth.currentOrganizationId);
  const settings = useAppSelector(selectRuntimeSettings);
  const loading = useAppSelector(selectRuntimeSettingsLoading);
  const saving = useAppSelector(selectRuntimeSettingsSaving);
  const providerKeys = useAppSelector(selectProviderKeys);
  const models = useAppSelector(selectAvailableModels);

  const [form, setForm] = useState<RuntimeSettingsPlain | null>(null);

  useEffect(() => {
    if (!orgId) return;
    dispatch(fetchRuntimeSettings());
    dispatch(fetchProviderKeys());
    dispatch(fetchAvailableModels());
  }, [dispatch, orgId]);

  useEffect(() => {
    if (!settings) return;
    // eslint-disable-next-line react/react-compiler -- sync form fields when the fetched settings load
    setForm(settings);
  }, [settings]);

  const eligibleKeys = useMemo(
    () => Object.values(providerKeys).filter((k) => k.isEnabled && k.isValid),
    [providerKeys],
  );

  const keyOptions = useMemo(
    () => [
      { value: "", label: "None (each agent supplies its own key)" },
      ...eligibleKeys.map((k) => ({ value: k.id, label: `${k.label} (${k.provider})` })),
    ],
    [eligibleKeys],
  );

  const defaultKey = eligibleKeys.find((k) => k.id === form?.defaultProviderKeyId);
  const defaultKeyMissing =
    !!form?.defaultProviderKeyId && Object.keys(providerKeys).length > 0 && !defaultKey;

  const modelOptions = useMemo(
    () => [
      { value: "", label: "None" },
      ...models
        .filter((m) => !defaultKey || m.provider === defaultKey.provider)
        .map((m) => ({ value: m.id, label: m.displayName || m.id })),
    ],
    [models, defaultKey],
  );

  if (!form) {
    return <SettingGroupSkeleton rows={6} />;
  }

  const update = (patch: Partial<RuntimeSettingsPlain>) =>
    setForm((f) => (f ? { ...f, ...patch } : f));

  const busy = loading || saving;

  return (
    <>
      <SettingGroup>
        <SettingRow
          stackOnMobile
          title="Default provider key"
          description="Used when an agent has no key of its own. Only enabled, valid keys are listed."
          below={
            defaultKeyMissing && (
              <p className="text-sm text-amber-600 dark:text-amber-400">
                The saved key was deleted, disabled or is no longer valid. Agents without their own
                key cannot run until you pick another one and save.
              </p>
            )
          }
        >
          <Select
            value={form.defaultProviderKeyId}
            onChange={(v) => {
              const nextKey = eligibleKeys.find((k) => k.id === v);
              const keepModel =
                !nextKey ||
                models.some(
                  (m) => m.id === form.defaultChatModel && m.provider === nextKey.provider,
                );
              update({
                defaultProviderKeyId: v,
                defaultChatModel: keepModel ? form.defaultChatModel : "",
              });
            }}
            options={keyOptions}
            disabled={busy}
          />
        </SettingRow>

        <SettingRow
          stackOnMobile
          title="Default chat model"
          description="Used when an agent has no model of its own. Limited to the default key's provider."
        >
          <Select
            value={form.defaultChatModel}
            onChange={(v) => update({ defaultChatModel: v })}
            options={modelOptions}
            disabled={busy}
          />
        </SettingRow>

        <SettingRow
          title="Image resolution ceiling"
          description="A 4K image costs several times a 1K one."
        >
          <Select
            value={form.imageMaxResolution}
            onChange={(v) => update({ imageMaxResolution: v })}
            options={IMAGE_RESOLUTION_OPTIONS}
            disabled={busy}
          />
        </SettingRow>

        <SettingRow
          title="Image quality ceiling"
          description="High quality costs substantially more than low."
        >
          <Select
            value={form.imageMaxQuality}
            onChange={(v) => update({ imageMaxQuality: v })}
            options={IMAGE_QUALITY_OPTIONS}
            disabled={busy}
          />
        </SettingRow>

        <SettingRow
          title="Personal memory bridge"
          description="Opted-in members can add their own personal memory, read-only, to agent runs in shared spaces."
        >
          <ToggleSwitch
            enabled={form.personalMemoryBridgeEnabled}
            onChange={(v) => update({ personalMemoryBridgeEnabled: v })}
            disabled={busy}
          />
        </SettingRow>

        <SettingRow
          title="Provider failover"
          description="On a provider error, retry the run against the agent's fallback models."
        >
          <ToggleSwitch
            enabled={form.failoverEnabled}
            onChange={(v) => update({ failoverEnabled: v })}
            disabled={busy}
          />
        </SettingRow>

        <SettingRow
          title="Resume interrupted runs"
          description="Let clients reconnect to an in-flight run after a reload."
        >
          <ToggleSwitch
            enabled={form.resumeEnabled}
            onChange={(v) => update({ resumeEnabled: v })}
            disabled={busy}
          />
        </SettingRow>

        <SettingRow
          title="Send deadline (seconds)"
          description="Wall-clock budget for a single agent run before it is abandoned."
        >
          <NumberInput
            min="1"
            value={form.sendDeadlineSeconds}
            onChange={(e) => update({ sendDeadlineSeconds: parseInt(e.target.value, 10) || 0 })}
            className="w-28"
            disabled={busy}
          />
        </SettingRow>

        <SettingRow
          title="Circuit breaker failure threshold"
          description="Consecutive provider failures before the breaker opens."
        >
          <NumberInput
            min="1"
            value={form.circuitBreakerFailureThreshold}
            onChange={(e) =>
              update({
                circuitBreakerFailureThreshold: parseInt(e.target.value, 10) || 0,
              })
            }
            className="w-28"
            disabled={busy}
          />
        </SettingRow>

        <SettingRow
          title="Circuit breaker recovery (seconds)"
          description="How long the breaker stays open before probing the provider again."
        >
          <NumberInput
            min="1"
            value={form.circuitBreakerRecoverySeconds}
            onChange={(e) =>
              update({
                circuitBreakerRecoverySeconds: parseInt(e.target.value, 10) || 0,
              })
            }
            className="w-28"
            disabled={busy}
          />
        </SettingRow>
      </SettingGroup>

      <SettingsFooter
        onSave={() => dispatch(saveRuntimeSettings(form))}
        saving={saving}
        disabled={loading}
      />
    </>
  );
}

function BudgetTab() {
  const dispatch = useAppDispatch();
  const orgId = useAppSelector((s) => s.auth.currentOrganizationId);
  const budget = useAppSelector((s) => s.agentsGovernance.budget);
  const spend = useAppSelector((s) => s.agentsGovernance.spend);
  const displayCurrency = useAppSelector((s) => s.agentsGovernance.displayCurrency);
  const loading = useAppSelector((s) => s.agentsGovernance.loadingBudget);
  const saving = useAppSelector((s) => s.agentsGovernance.savingBudget);

  const [monthlyLimit, setMonthlyLimit] = useState("");
  const [imageLimit, setImageLimit] = useState("");
  const [hardLimit, setHardLimit] = useState(false);
  const [thresholds, setThresholds] = useState("50, 75, 90");
  const [resetDay, setResetDay] = useState("1");

  useEffect(() => {
    if (!orgId) return;
    dispatch(fetchOrgBudget());
    dispatch(fetchCurrentSpend());
    dispatch(fetchDisplayCurrency());
  }, [dispatch, orgId]);

  useEffect(() => {
    if (!budget) return;
    // eslint-disable-next-line react/react-compiler -- syncing form fields when the fetched budget loads or changes
    setMonthlyLimit(budget.monthlyLimit ?? "");
    setImageLimit(budget.imageMonthlyLimit?.toString() ?? "");
    setHardLimit(budget.hardLimit);
    setThresholds(budget.alertThresholds.join(", "));
    setResetDay(budget.resetDay.toString());
  }, [budget]);

  const budgetCurrency = budget?.currency || displayCurrency;

  const parsedThresholds = useMemo(() => {
    return thresholds
      .split(",")
      .map((t) => parseInt(t.trim(), 10))
      .filter((n) => Number.isFinite(n) && n > 0 && n <= 100);
  }, [thresholds]);

  const parsedResetDay = parseInt(resetDay, 10);
  const resetDayValid =
    Number.isFinite(parsedResetDay) && parsedResetDay >= 1 && parsedResetDay <= 28;

  const handleSave = () => {
    if (!resetDayValid) return;
    dispatch(
      updateOrgBudget({
        monthlyLimit: monthlyLimit.trim() || null,
        imageMonthlyLimit: imageLimit.trim() ? parseInt(imageLimit.trim(), 10) : null,
        hardLimit,
        alertThresholds: parsedThresholds,
        resetDay: parsedResetDay,
        currency: budgetCurrency,
      }),
    );
  };

  const spendPct = useMemo(() => {
    if (!spend?.spend || !monthlyLimit) return null;
    const s = parseFloat(spend.spend);
    const cap = parseFloat(monthlyLimit);
    if (!cap) return null;
    return Math.min(100, Math.round((s / cap) * 100));
  }, [spend, monthlyLimit]);

  return (
    <>
      {spend && (
        <Card tone="surface" className="flex items-center justify-between gap-4 p-4 md:px-5">
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">Current period spend</div>
            <div className="text-lg font-semibold tabular-nums">
              {formatCurrency(spend.spend || "0", spend.currency || budgetCurrency)}
              {monthlyLimit && (
                <span className="text-sm font-normal text-muted-foreground ml-1">
                  / {formatCurrency(monthlyLimit, budgetCurrency)}
                </span>
              )}
            </div>
          </div>
          {spendPct !== null && (
            <div className="w-32">
              <div className="h-2 rounded-full bg-muted overflow-hidden">
                <div
                  className={cn(
                    "h-full",
                    spendPct >= 90
                      ? "bg-red-500"
                      : spendPct >= 75
                        ? "bg-amber-500"
                        : "bg-emerald-500",
                  )}
                  style={{ width: `${spendPct}%` }}
                />
              </div>
              <div className="text-xs text-muted-foreground text-right mt-1">{spendPct}%</div>
            </div>
          )}
        </Card>
      )}

      <SettingGroup>
        <SettingRow title={`Monthly spend cap (${budgetCurrency})`}>
          <NumberInput
            min="0"
            step="0.01"
            placeholder="No cap"
            value={monthlyLimit}
            onChange={(e) => setMonthlyLimit(e.target.value)}
            className="w-40"
            disabled={loading || saving}
          />
        </SettingRow>

        <SettingRow title="Monthly image cap">
          <NumberInput
            min="0"
            placeholder="No cap"
            value={imageLimit}
            onChange={(e) => setImageLimit(e.target.value)}
            className="w-40"
            disabled={loading || saving}
          />
        </SettingRow>

        <SettingRow
          title="Hard limit"
          description="When on, requests are rejected once the cap is reached. When off, requests proceed and a warning is logged."
        >
          <ToggleSwitch enabled={hardLimit} onChange={setHardLimit} disabled={loading || saving} />
        </SettingRow>

        <SettingRow
          title="Alert thresholds (%)"
          description="Notifies org admins at each percentage of the cap."
        >
          <Input
            type="text"
            placeholder="50, 75, 90"
            value={thresholds}
            onChange={(e) => setThresholds(e.target.value)}
            className="w-40"
            disabled={loading || saving}
          />
        </SettingRow>

        <SettingRow title="Reset day of the month (1-28)">
          <NumberInput
            min="1"
            max="28"
            value={resetDay}
            onChange={(e) => setResetDay(e.target.value)}
            className="w-24"
            disabled={loading || saving}
          />
        </SettingRow>
      </SettingGroup>

      <SettingsFooter onSave={handleSave} saving={saving} disabled={loading || !resetDayValid} />
    </>
  );
}

function RateLimitsTab() {
  const dispatch = useAppDispatch();
  const orgId = useAppSelector((s) => s.auth.currentOrganizationId);
  const limits = useAppSelector((s) => s.agentsGovernance.rateLimits);
  const loading = useAppSelector((s) => s.agentsGovernance.loadingRateLimits);

  useEffect(() => {
    if (!orgId) return;
    dispatch(fetchRateLimits());
  }, [dispatch, orgId]);

  if (loading && limits.length === 0) return <SettingGroupSkeleton rows={5} />;

  return (
    <SettingGroup>
      {limits.map((row) => (
        <RateLimitRow key={row.kind} row={row} />
      ))}
    </SettingGroup>
  );
}

function RateLimitRow({ row }: { row: RateLimitState }) {
  const dispatch = useAppDispatch();
  const saving = useAppSelector((s) => s.agentsGovernance.savingRateLimit);
  const label = RATE_LIMIT_LABELS[row.kind] ?? `Rate limit ${row.kind}`;

  const [limit, setLimit] = useState(row.limit.toString());
  const [windowSec, setWindowSec] = useState(row.windowSeconds.toString());

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- syncing form fields when the row prop changes after a save
    setLimit(row.limit.toString());
    setWindowSec(row.windowSeconds.toString());
  }, [row.limit, row.windowSeconds]);

  const dirty = limit !== row.limit.toString() || windowSec !== row.windowSeconds.toString();
  const parsedLimit = parseInt(limit, 10);
  const parsedWindow = parseInt(windowSec, 10);
  const valid =
    Number.isFinite(parsedLimit) &&
    parsedLimit > 0 &&
    Number.isFinite(parsedWindow) &&
    parsedWindow > 0;

  const handleSave = () => {
    if (!valid) return;
    dispatch(upsertRateLimit({ kind: row.kind, limit: parsedLimit, windowSeconds: parsedWindow }));
  };

  const handleReset = () => {
    dispatch(deleteRateLimit({ kind: row.kind }));
  };

  return (
    <SettingRow
      stackOnMobile
      title={label}
      badge={!row.isOverride && <StatusPill tone="default">Default</StatusPill>}
    >
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-1">
          <NumberInput
            min="1"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            className="w-24"
            disabled={saving}
          />
          <span className="text-xs text-muted-foreground">/</span>
          <NumberInput
            min="1"
            value={windowSec}
            onChange={(e) => setWindowSec(e.target.value)}
            className="w-24"
            disabled={saving}
          />
          <span className="text-xs text-muted-foreground whitespace-nowrap">sec</span>
        </div>
        {row.isOverride && (
          <Button variant="ghost" size="sm" onClick={handleReset} disabled={saving}>
            Reset
          </Button>
        )}
        <Button size="sm" onClick={handleSave} disabled={!dirty || !valid || saving}>
          Save
        </Button>
      </div>
    </SettingRow>
  );
}

function CurrenciesTab() {
  const dispatch = useAppDispatch();
  const orgId = useAppSelector((s) => s.auth.currentOrganizationId);
  const displayCurrency = useAppSelector((s) => s.agentsGovernance.displayCurrency);
  const rates = useAppSelector((s) => s.agentsGovernance.currencyRates);
  const loading = useAppSelector((s) => s.agentsGovernance.loadingCurrencyRates);
  const savingRate = useAppSelector((s) => s.agentsGovernance.savingCurrencyRate);
  const savingDisplay = useAppSelector((s) => s.agentsGovernance.savingDisplayCurrency);

  const [picked, setPicked] = useState(displayCurrency);
  const [newFrom, setNewFrom] = useState("USD");
  const [newTo, setNewTo] = useState(displayCurrency || "USD");
  const [newRate, setNewRate] = useState("");

  useEffect(() => {
    if (!orgId) return;
    dispatch(fetchDisplayCurrency());
    dispatch(fetchCurrencyRates());
  }, [dispatch, orgId]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- syncing form select when the org's display currency loads
    setPicked(displayCurrency);
    setNewTo(displayCurrency || "USD");
  }, [displayCurrency]);

  const handleSaveDisplay = () => {
    if (!picked || picked === displayCurrency) return;
    dispatch(setDisplayCurrency({ currency: picked }));
  };

  const parsedRate = parseFloat(newRate);
  const canAddRate =
    newFrom.length === 3 &&
    newTo.length === 3 &&
    newFrom !== newTo &&
    Number.isFinite(parsedRate) &&
    parsedRate > 0;

  const handleAddRate = () => {
    if (!canAddRate) return;
    dispatch(
      upsertCurrencyRate({
        fromCurrency: newFrom.toUpperCase(),
        toCurrency: newTo.toUpperCase(),
        rate: newRate,
      }),
    );
    setNewRate("");
  };

  return (
    <>
      <SettingGroup>
        <SettingRow stackOnMobile title="Display currency">
          <div className="flex items-center gap-2">
            <Select
              value={picked}
              onChange={setPicked}
              disabled={savingDisplay}
              options={COMMON_CURRENCIES.map((c) => ({
                value: c,
                label: `${c} (${currencySymbol(c)})`,
              }))}
            />
            <Button
              size="md"
              onClick={handleSaveDisplay}
              disabled={savingDisplay || picked === displayCurrency}
            >
              {savingDisplay ? "Saving..." : "Save"}
            </Button>
          </div>
        </SettingRow>
      </SettingGroup>

      <PageSection
        title="Exchange rates"
        description="Needed when a model is priced in another currency. Each direction is its own row. A new rate applies to costs recorded after it."
      >
        <Table>
          <TableHeader>
            <TableRow hoverable={false}>
              <TableHead>From</TableHead>
              <TableHead>To</TableHead>
              <TableHead align="right">Rate</TableHead>
              <TableHead className="hidden md:table-cell">Updated</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && rates.length === 0 ? (
              <TableLoading colSpan={5} />
            ) : rates.length === 0 ? (
              <TableEmpty colSpan={5} title="No exchange rates configured." />
            ) : (
              rates.map((r) => (
                <TableRow key={`${r.fromCurrency}-${r.toCurrency}`}>
                  <TableCell className="font-mono">{r.fromCurrency}</TableCell>
                  <TableCell className="font-mono">{r.toCurrency}</TableCell>
                  <TableCell align="right" className="tabular-nums">
                    {r.rate}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground hidden md:table-cell">
                    {new Date(r.updatedAt).toLocaleDateString()}
                  </TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        dispatch(
                          deleteCurrencyRate({
                            fromCurrency: r.fromCurrency,
                            toCurrency: r.toCurrency,
                          }),
                        )
                      }
                      aria-label="Delete rate"
                      className="text-muted-foreground hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10"
                    >
                      <Trash size={14} />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        <Card tone="surface" className="flex flex-wrap items-end gap-3 p-4 md:p-5">
          <div>
            <label className="mb-1 block text-sm text-muted-foreground">From</label>
            <Select
              value={newFrom}
              onChange={setNewFrom}
              options={COMMON_CURRENCIES.map((c) => ({ value: c, label: c }))}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm text-muted-foreground">To</label>
            <Select
              value={newTo}
              onChange={setNewTo}
              options={COMMON_CURRENCIES.map((c) => ({ value: c, label: c }))}
            />
          </div>
          <div className="flex-1 min-w-32">
            <label className="mb-1 block text-sm text-muted-foreground">Rate</label>
            <NumberInput
              step="0.0001"
              min="0"
              placeholder="e.g. 0.92"
              value={newRate}
              onChange={(e) => setNewRate(e.target.value)}
            />
          </div>
          <Button onClick={handleAddRate} disabled={!canAddRate || savingRate} size="lg">
            {savingRate ? "Saving..." : "Add / update"}
          </Button>
        </Card>
      </PageSection>
    </>
  );
}
