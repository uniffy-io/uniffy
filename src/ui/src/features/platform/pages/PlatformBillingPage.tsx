import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { toast } from "sonner";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import {
  ArrowsClockwise,
  CreditCard,
  DotsThreeVertical,
  Gift,
  PencilSimple,
  Sparkle,
  Tag,
  Warning,
  XCircle,
} from "@phosphor-icons/react";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { cn } from "@/shared/utils/cn";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SearchField } from "@/components/ui/search-field";
import { LoadMoreButton } from "@/components/ui/collection";
import { ActionMenu, ActionMenuItem, ActionMenuSeparator } from "@/components/ui/action-menu";
import { ReasonDialog } from "@/components/ui/reason-dialog";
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
import { formatFileSize, formatProtoDate } from "@/shared/utils/dateFormatting";
import { formatMinorUnits } from "@/shared/utils/currencyFormatting";
import { getAvatarGradientStyle, getInitials } from "@/components/subject/utils";
import { StorageProgressBar } from "@/features/admin/components/storage/StorageProgressBar";
import {
  BillingPill,
  ComplimentaryPill,
  SubscriptionStatusPill,
} from "@/features/billing/components/BillingPill";
import { useBillingEnabled } from "@/features/billing/hooks/useBillingEnabled";
import {
  offersFromProto,
  PLAN_TO_PROTO,
  statusFromProto,
} from "@/features/billing/store/billingConverters";
import type { BillingPlanOfferInfo } from "@/features/billing/types/billing";
import {
  catalogCurrency,
  isOverMemberLimit,
  isOverStorageLimit,
  planName,
} from "@/features/billing/utils/subscription";
import { platformBillingApi } from "@/features/platform/api/platformBillingApi";
import {
  CustomPricePill,
  OldPricePill,
  SpecialTermsPill,
} from "@/features/platform/components/BillingAccountPills";
import { ApplyCurrentTermsChoice } from "@/features/platform/components/ApplyCurrentTermsChoice";
import { CompPlanDialog } from "@/features/platform/components/CompPlanDialog";
import { CustomPriceDialog } from "@/features/platform/components/CustomPriceDialog";
import { PlanTermsSection } from "@/features/platform/components/PlanTermsSection";
import { SpecialTermsDialog } from "@/features/platform/components/SpecialTermsDialog";
import { reasonActionCopy, type ReasonAction } from "@/features/platform/utils/accountActions";
import {
  compPlanLabel,
  currentTermsCaps,
  customPricesOf,
  effectivePlanLabel,
  hiddenSubscriptionLabel,
  specialTermsSummary,
} from "@/features/platform/utils/accountTerms";
import {
  appendAccounts,
  type BillingPageChange,
  fetchLoadedAccounts,
  followUpReload,
  refreshAccounts,
  refreshAfter,
  replaceAccount,
} from "@/features/platform/utils/billingAccounts";
import { toastBillingRefusal } from "@/features/platform/utils/billingRefusal";
import { OPERATOR_NOTE_MAX_LENGTH } from "@/features/platform/utils/operatorNote";
import type { PlatformBillingAccount } from "@uniffy/proto/superadmin/v1/platform_billing_pb";

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 250;
const BACKGROUND_JOBS_RELOAD_DELAY_MS = 5_000;
const COLUMN_COUNT = 5;

type EditDialog =
  | { kind: "comp"; account: PlatformBillingAccount }
  | { kind: "special"; account: PlatformBillingAccount }
  | { kind: "custom_price"; account: PlatformBillingAccount };

function OverLimitPill() {
  return (
    <BillingPill tone="danger">
      <Warning size={11} weight="fill" />
      Over limit
    </BillingPill>
  );
}

function PageHeading() {
  return (
    <div>
      <div className="flex items-center gap-3 mb-2">
        <CreditCard size={24} weight="duotone" className="text-primary shrink-0" />
        <h1 className="text-xl md:text-2xl font-bold">Billing</h1>
      </div>
      <p className="text-muted-foreground text-sm">
        Plan terms, subscriptions and usage for every organization. A complimentary plan gives an
        organization a plan without payment. Billing metadata only. Tenant content is unreachable
        from here.
      </p>
    </div>
  );
}

function SectionHeading({ title, description }: { title: string; description?: string }) {
  return (
    <div>
      <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
        {title}
      </h2>
      {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
    </div>
  );
}

function MenuEntry({
  icon,
  label,
  onSelect,
  destructive = false,
}: {
  icon: ReactNode;
  label: string;
  onSelect: () => void;
  destructive?: boolean;
}) {
  return (
    <ActionMenuItem type="button" destructive={destructive} onClick={onSelect}>
      {icon} {label}
    </ActionMenuItem>
  );
}

interface RowActionsProps {
  account: PlatformBillingAccount;
  plans: BillingPlanOfferInfo[];
  onEdit: (dialog: EditDialog) => void;
  onReason: (action: ReasonAction) => void;
}

function RowActions({ account, plans, onEdit, onReason }: RowActionsProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const hasComp = account.compPlan !== undefined;
  const hasSpecial = account.specialTerms !== undefined;
  const run = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  return (
    <>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="icon"
        className="h-11 w-11 md:h-7 md:w-7"
        onClick={() => setOpen((value) => !value)}
        aria-label={`Billing actions for ${account.organizationName}`}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <DotsThreeVertical size={16} weight="bold" />
      </Button>
      <ActionMenu
        label="Billing actions"
        open={open}
        onClose={() => setOpen(false)}
        triggerRef={triggerRef}
      >
        <MenuEntry
          icon={
            hasComp ? (
              <PencilSimple size={14} weight="duotone" />
            ) : (
              <Gift size={14} weight="duotone" />
            )
          }
          label={hasComp ? "Edit complimentary plan" : "Grant complimentary plan"}
          onSelect={run(() => onEdit({ kind: "comp", account }))}
        />
        {hasComp && (
          <MenuEntry
            icon={<XCircle size={14} weight="duotone" />}
            label="End complimentary plan"
            destructive
            onSelect={run(() => onReason({ kind: "clear_comp", account }))}
          />
        )}
        <ActionMenuSeparator />
        <MenuEntry
          icon={<Sparkle size={14} weight="duotone" />}
          label={hasSpecial ? "Edit special terms" : "Set special terms"}
          onSelect={run(() => onEdit({ kind: "special", account }))}
        />
        {hasSpecial && (
          <MenuEntry
            icon={<XCircle size={14} weight="duotone" />}
            label="End special terms"
            destructive
            onSelect={run(() => onReason({ kind: "clear_special", account }))}
          />
        )}
        <ActionMenuSeparator />
        <MenuEntry
          icon={<Tag size={14} weight="duotone" />}
          label="Set custom price"
          onSelect={run(() => onEdit({ kind: "custom_price", account }))}
        />
        {customPricesOf(account).map((price) => (
          <MenuEntry
            key={price.plan}
            icon={<XCircle size={14} weight="duotone" />}
            label={`Remove custom ${planName(price.plan, plans)} price`}
            destructive
            onSelect={run(() =>
              onReason({ kind: "clear_custom_price", account, plan: price.plan }),
            )}
          />
        ))}
        {account.priceBehind && (
          <MenuEntry
            icon={<ArrowsClockwise size={14} weight="duotone" />}
            label="Move to current price"
            onSelect={run(() => onReason({ kind: "move_price", account }))}
          />
        )}
      </ActionMenu>
    </>
  );
}

function AccountRow({
  account,
  plans,
  currency,
  onEdit,
  onReason,
}: {
  account: PlatformBillingAccount;
  plans: BillingPlanOfferInfo[];
  currency: string;
  onEdit: (dialog: EditDialog) => void;
  onReason: (action: ReasonAction) => void;
}) {
  const status = statusFromProto(account.status);
  const hasComp = account.compPlan !== undefined;
  const compUntil = account.compUntil ? timestampDate(account.compUntil).toISOString() : null;
  const subscriptionLabel = hiddenSubscriptionLabel(account, plans);
  const usedBytes = Number(account.storageUsedBytes);
  const quotaBytes =
    account.storageQuotaBytes !== undefined ? Number(account.storageQuotaBytes) : null;
  const overMembers = isOverMemberLimit(account.activeMembers, account.maxMembers);
  const overStorage = isOverStorageLimit(usedBytes, quotaBytes);

  return (
    <TableRow>
      <TableCell>
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="hidden lg:flex w-10 h-10 rounded-lg items-center justify-center text-sm font-semibold text-white shrink-0"
            style={getAvatarGradientStyle(account.organizationName)}
          >
            {getInitials(account.organizationName)}
          </div>
          <div className="min-w-0 max-w-36 lg:max-w-44">
            <p className="font-semibold text-foreground truncate" title={account.organizationName}>
              {account.organizationName}
            </p>
            <p className="text-xs text-muted-foreground font-mono truncate">
              {account.organizationSlug}
            </p>
            {account.overLimit && (
              <div className="mt-1 lg:hidden">
                <OverLimitPill />
              </div>
            )}
          </div>
        </div>
      </TableCell>
      <TableCell>
        <div className="flex flex-col items-start gap-1">
          <span className="whitespace-nowrap font-medium text-foreground">
            {effectivePlanLabel(account, plans)}
          </span>
          {account.effectiveSeats !== undefined && (
            <span className="text-xs text-muted-foreground whitespace-nowrap">
              {account.effectiveSeats} {account.effectiveSeats === 1 ? "seat" : "seats"}
            </span>
          )}
          {subscriptionLabel && (
            <span className="text-xs text-muted-foreground whitespace-nowrap">
              Subscription {subscriptionLabel}
            </span>
          )}
          {account.unitAmount !== undefined && (
            <span className="text-xs text-muted-foreground whitespace-nowrap">
              Pays {formatMinorUnits(Number(account.unitAmount), currency, { trimWhole: true })} per
              seat
            </span>
          )}
          {hasComp && (
            <ComplimentaryPill until={compUntil} planLabel={compPlanLabel(account, plans)} />
          )}
          {hasComp && account.compReason && (
            <span
              className="hidden xl:block max-w-48 truncate text-xs text-subtle-foreground"
              title={account.compReason}
            >
              {account.compReason}
            </span>
          )}
          <SpecialTermsPill account={account} />
          {account.specialTerms && (
            <span
              className="hidden xl:block max-w-48 truncate text-xs text-subtle-foreground"
              title={account.specialTerms.reason}
            >
              {specialTermsSummary(account.specialTerms)}
            </span>
          )}
          <CustomPricePill account={account} plans={plans} currency={currency} />
          <OldPricePill account={account} plans={plans} currency={currency} />
          <span className="lg:hidden">
            <SubscriptionStatusPill status={status} />
          </span>
        </div>
      </TableCell>
      <TableCell className="hidden lg:table-cell">
        <div className="flex flex-col items-start gap-1">
          <SubscriptionStatusPill status={status} />
          {account.currentPeriodEnd && (
            <span className="text-xs text-muted-foreground whitespace-nowrap">
              {account.cancelAtPeriodEnd ? "Ends" : "Renews"}{" "}
              {formatProtoDate(account.currentPeriodEnd)}
            </span>
          )}
          {account.overLimit && <OverLimitPill />}
        </div>
      </TableCell>
      <TableCell className="hidden lg:table-cell">
        <div className="w-32 space-y-1.5 text-xs whitespace-nowrap">
          <p
            className={cn(overMembers ? "text-red-600 dark:text-red-400" : "text-muted-foreground")}
          >
            <span
              className={cn(
                "font-medium tabular-nums",
                overMembers ? "font-semibold" : "text-foreground",
              )}
            >
              {account.activeMembers}
            </span>
            {account.maxMembers !== undefined
              ? ` of ${account.maxMembers} members`
              : ` ${account.activeMembers === 1 ? "member" : "members"}, no cap`}
          </p>
          <StorageProgressBar
            usedBytes={usedBytes}
            quotaBytes={quotaBytes}
            showLabels={false}
            size="sm"
          />
          <p
            className={cn(
              overStorage ? "font-medium text-red-600 dark:text-red-400" : "text-muted-foreground",
            )}
          >
            {quotaBytes !== null
              ? `${formatFileSize(usedBytes)} of ${formatFileSize(quotaBytes)}`
              : `${formatFileSize(usedBytes)}, no cap`}
          </p>
        </div>
      </TableCell>
      <TableCell align="right">
        <RowActions account={account} plans={plans} onEdit={onEdit} onReason={onReason} />
      </TableCell>
    </TableRow>
  );
}

/** Runs a reason-gated row action and returns the organization's row as it now stands. */
async function runReasonAction(
  action: ReasonAction,
  reason: string,
  applyCurrentTerms: boolean,
): Promise<PlatformBillingAccount | undefined> {
  const organizationId = action.account.organizationId;
  switch (action.kind) {
    case "clear_comp":
      return (await platformBillingApi.clearComp({ organizationId, reason })).account;
    case "clear_special":
      return (await platformBillingApi.clearSpecialTerms({ organizationId, reason })).account;
    case "clear_custom_price":
      return (
        await platformBillingApi.clearCustomPrice({
          organizationId,
          plan: PLAN_TO_PROTO[action.plan],
          reason,
        })
      ).account;
    case "move_price":
      return (
        await platformBillingApi.moveToCurrentPrice({ organizationId, reason, applyCurrentTerms })
      ).account;
  }
}

interface BillingAccountsProps {
  /** Bumped when plan terms or background jobs changed rows; refreshes the loaded rows in place. */
  revision: number;
  /** A row action may change the Plans section counts. */
  onAccountChanged: () => void;
}

function BillingAccounts({ revision, onAccountChanged }: BillingAccountsProps) {
  const [rows, setRows] = useState<PlatformBillingAccount[]>([]);
  const [plans, setPlans] = useState<BillingPlanOfferInfo[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [overLimitOnly, setOverLimitOnly] = useState(false);
  const [editDialog, setEditDialog] = useState<EditDialog | null>(null);
  const [reasonAction, setReasonAction] = useState<ReasonAction | null>(null);
  const [runningReason, setRunningReason] = useState(false);
  const [applyCurrentTerms, setApplyCurrentTerms] = useState(false);
  // A newer filter supersedes a request still in flight.
  const requestRef = useRef(0);
  // Read by the background refresh, which runs after the rows it covers were rendered.
  const loadedCountRef = useRef(0);
  const handledRevisionRef = useRef(revision);
  const currency = catalogCurrency(plans) ?? "";

  useEffect(() => {
    loadedCountRef.current = rows.length;
  }, [rows.length]);

  useEffect(() => {
    const handle = window.setTimeout(() => setQuery(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [search]);

  const fetchFirstPage = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const response = await platformBillingApi.list({
        search: query,
        overLimit: overLimitOnly,
        pageSize: PAGE_SIZE,
      });
      if (request !== requestRef.current) return;
      setRows(response.accounts);
      setPlans(offersFromProto(response.plans));
      setNextCursor(response.nextCursor);
    } catch (error) {
      if (request !== requestRef.current) return;
      // Rows from the previous filter would read as answers to this one.
      setRows([]);
      setNextCursor(undefined);
      setLoadFailed(true);
      toastBillingRefusal(error, "Could not load billing");
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [query, overLimitOnly]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount and on every filter change; fetchFirstPage raises the loading flag before awaiting the API
    fetchFirstPage();
  }, [fetchFirstPage]);

  /**
   * New values for every loaded row and the plans they are offered, without the loading state
   * and without dropping pages, so an operator deep in the list keeps their place.
   */
  const refreshLoaded = useCallback(async () => {
    const request = requestRef.current;
    try {
      const { accounts, last } = await fetchLoadedAccounts(
        (pageSize, cursor) =>
          platformBillingApi.list({ search: query, overLimit: overLimitOnly, pageSize, cursor }),
        loadedCountRef.current,
        PAGE_SIZE,
      );
      if (request !== requestRef.current) return;
      setRows((previous) => refreshAccounts(previous, accounts));
      setPlans(offersFromProto(last.plans));
    } catch {
      // The listed rows stay as they were; the next filter change or reload loads them afresh.
    }
  }, [query, overLimitOnly]);

  useEffect(() => {
    if (handledRevisionRef.current === revision) return;
    handledRevisionRef.current = revision;
    void refreshLoaded();
  }, [refreshLoaded, revision]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    const request = requestRef.current;
    setLoadingMore(true);
    try {
      const response = await platformBillingApi.list({
        search: query,
        overLimit: overLimitOnly,
        pageSize: PAGE_SIZE,
        cursor: nextCursor,
      });
      if (request !== requestRef.current) return;
      setRows((previous) => appendAccounts(previous, response.accounts));
      setPlans(offersFromProto(response.plans));
      setNextCursor(response.nextCursor);
    } catch (error) {
      toastBillingRefusal(error, "Could not load more organizations");
    } finally {
      setLoadingMore(false);
    }
  };

  const storeAccount = (account: PlatformBillingAccount) => {
    setRows((previous) => replaceAccount(previous, account));
    onAccountChanged();
  };

  const openReasonAction = (action: ReasonAction) => {
    // Applying the current limits is opted into afresh for every move.
    setApplyCurrentTerms(false);
    setReasonAction(action);
  };

  const confirmReason = async (reason: string) => {
    if (!reasonAction) return;
    const copy = reasonActionCopy(reasonAction, plans, currency, applyCurrentTerms);
    setRunningReason(true);
    try {
      const account = await runReasonAction(reasonAction, reason, applyCurrentTerms);
      if (account) storeAccount(account);
      else onAccountChanged();
      toast.success(copy.success);
      setReasonAction(null);
    } catch (error) {
      toastBillingRefusal(error, copy.failure);
    } finally {
      setRunningReason(false);
    }
  };

  const filtered = query !== "" || overLimitOnly;
  const reasonCopy = reasonAction
    ? reasonActionCopy(reasonAction, plans, currency, applyCurrentTerms)
    : null;

  return (
    <>
      <div className="flex flex-col sm:flex-row sm:items-center gap-2 md:gap-4">
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Search by name or slug..."
          aria-label="Search organizations"
          containerClassName="flex-1 max-w-sm"
        />
        <Checkbox
          label="Over limit only"
          checked={overLimitOnly}
          onChange={(e) => setOverLimitOnly(e.target.checked)}
        />
      </div>

      <Table>
        <TableHeader>
          <TableRow hoverable={false}>
            <TableHead>Organization</TableHead>
            <TableHead>Plan</TableHead>
            <TableHead className="hidden lg:table-cell">Status</TableHead>
            <TableHead className="hidden lg:table-cell">Usage</TableHead>
            <TableHead align="right">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableLoading colSpan={COLUMN_COUNT} message="Loading organizations..." />
          ) : loadFailed ? (
            <TableEmpty
              colSpan={COLUMN_COUNT}
              icon={<Warning size={48} weight="duotone" />}
              title="Billing could not load"
              description="Try again in a moment."
              action={
                <Button variant="outline" size="sm" onClick={() => void fetchFirstPage()}>
                  Try again
                </Button>
              }
            />
          ) : rows.length === 0 ? (
            <TableEmpty
              colSpan={COLUMN_COUNT}
              icon={<CreditCard size={48} weight="duotone" />}
              title="No organizations match"
              description={
                overLimitOnly
                  ? "No organization is over its member or storage limit."
                  : filtered
                    ? "Try a different search term."
                    : "No organizations have been created yet."
              }
            />
          ) : (
            rows.map((account) => (
              <AccountRow
                key={account.organizationId}
                account={account}
                plans={plans}
                currency={currency}
                onEdit={setEditDialog}
                onReason={openReasonAction}
              />
            ))
          )}
        </TableBody>
      </Table>

      {!loading && rows.length > 0 && (
        <div className="flex flex-col items-center gap-3 text-xs text-muted-foreground sm:flex-row sm:justify-between">
          <span>
            {rows.length} {rows.length === 1 ? "organization" : "organizations"}
            {nextCursor ? " loaded" : ""}
          </span>
          {nextCursor && <LoadMoreButton onClick={loadMore} loading={loadingMore} />}
        </div>
      )}

      {editDialog?.kind === "comp" && (
        <CompPlanDialog
          account={editDialog.account}
          plans={plans}
          onClose={() => setEditDialog(null)}
          onSaved={storeAccount}
        />
      )}

      {editDialog?.kind === "special" && (
        <SpecialTermsDialog
          account={editDialog.account}
          onClose={() => setEditDialog(null)}
          onSaved={storeAccount}
        />
      )}

      {editDialog?.kind === "custom_price" && (
        <CustomPriceDialog
          account={editDialog.account}
          plans={plans}
          onClose={() => setEditDialog(null)}
          onSaved={storeAccount}
        />
      )}

      <ReasonDialog
        isOpen={!!reasonAction}
        onClose={() => {
          if (!runningReason) setReasonAction(null);
        }}
        onConfirm={confirmReason}
        title={reasonCopy?.title ?? ""}
        description={reasonCopy?.description}
        confirmLabel={reasonCopy?.confirmLabel}
        variant="warning"
        loading={runningReason}
        maxLength={OPERATOR_NOTE_MAX_LENGTH}
      >
        {reasonAction?.kind === "move_price" && (
          <ApplyCurrentTermsChoice
            checked={applyCurrentTerms}
            onChange={setApplyCurrentTerms}
            disabled={runningReason}
            change={currentTermsCaps(reasonAction.account, plans)}
          />
        )}
      </ReasonDialog>
    </>
  );
}

export function PlatformBillingPage() {
  useDocumentTitle("Platform Billing");
  const billingEnabled = useBillingEnabled();
  // Bumped to reload the Plans section counts, which organization actions change.
  const [plansRevision, setPlansRevision] = useState(0);
  // Bumped to refresh the loaded organization rows and the plans they are offered.
  const [accountsRevision, setAccountsRevision] = useState(0);
  // A raise reaches organizations through a background sweep and a move all through queued
  // jobs, so both lists refresh now and once more after the jobs had time to run. A larger
  // deployment may take longer; the toasts say the work runs in the background.
  const [backgroundJobsReload] = useState(() =>
    followUpReload(() => {
      setPlansRevision((value) => value + 1);
      setAccountsRevision((value) => value + 1);
    }, BACKGROUND_JOBS_RELOAD_DELAY_MS),
  );

  useEffect(() => backgroundJobsReload.cancel, [backgroundJobsReload]);

  const refresh = (change: BillingPageChange) => {
    const plan = refreshAfter(change);
    if (plan.afterJobs) {
      backgroundJobsReload.trigger();
      return;
    }
    if (plan.plans) setPlansRevision((value) => value + 1);
    if (plan.accounts) setAccountsRevision((value) => value + 1);
  };

  if (billingEnabled === false) return <Navigate to="/platform" replace />;

  return (
    <div className="space-y-6">
      <PageHeading />
      {billingEnabled ? (
        <>
          <PlanTermsSection
            revision={plansRevision}
            onPublished={(raised) => refresh(raised ? "published_raise" : "published")}
            onMovedAll={() => refresh("moved_all")}
          />
          <section className="space-y-3">
            <SectionHeading
              title="Organizations"
              description="Complimentary plans, special terms and custom prices apply to one organization each."
            />
            <BillingAccounts
              revision={accountsRevision}
              onAccountChanged={() => refresh("organization")}
            />
          </section>
        </>
      ) : (
        <Table>
          <TableBody>
            <TableLoading colSpan={1} message="Loading billing..." />
          </TableBody>
        </Table>
      )}
    </div>
  );
}
