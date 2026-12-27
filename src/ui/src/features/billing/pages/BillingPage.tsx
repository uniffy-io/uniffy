import { useState } from "react";
import { Navigate } from "react-router-dom";
import { toast } from "sonner";
import { CreditCard } from "@phosphor-icons/react";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "@/components/ui/notice";
import { CheckoutReturnNotices } from "@/features/billing/components/CheckoutReturnNotices";
import { CurrentPlanCard } from "@/features/billing/components/CurrentPlanCard";
import { InvoicesSection } from "@/features/billing/components/InvoicesSection";
import { PlanTiles } from "@/features/billing/components/PlanTiles";
import { SubscriptionChangeDialog } from "@/features/billing/components/SubscriptionChangeDialog";
import {
  useBilling,
  useBillingActions,
  useBillingInvoices,
  useBillingRole,
} from "@/features/billing/hooks/useBilling";
import { useBillingEnabled } from "@/features/billing/hooks/useBillingEnabled";
import { useCheckoutReturn } from "@/features/billing/hooks/useCheckoutReturn";
import { usePendingPayment } from "@/features/billing/hooks/usePendingPayment";
import type {
  BillingAccountInfo,
  BillingPlanId,
  BillingPlanOfferInfo,
  BillingUsageInfo,
} from "@/features/billing/types/billing";
import { isActivating } from "@/features/billing/utils/checkoutReturn";
import {
  findOffer,
  isOverLimit,
  paymentNotice,
  planName,
} from "@/features/billing/utils/subscription";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { formatDateFull } from "@/shared/utils/dateFormatting";
import { openInNewTab } from "@/shared/utils/navigation";

type BillingDialog = { kind: "change"; plan: BillingPlanId } | { kind: "cancel" } | null;

/** Plan, seats and invoices for org OWNER and ADMIN; only the owner changes anything. */
export function BillingPage() {
  useDocumentTitle("Billing");
  const enabled = useBillingEnabled();
  const { canRead } = useBillingRole();

  // Only a settled "disabled" leaves: an unknown answer keeps a Checkout return and its session id.
  if (enabled === false || !canRead) {
    return <Navigate to="/admin" replace />;
  }

  return (
    <PageContainer data-testid="billing-page">
      <PageHeader title="Billing" />
      {enabled === null ? <BillingSkeleton /> : <BillingContent />}
    </PageContainer>
  );
}

function BillingContent() {
  const { overview, account, plans, usage, canManage, loading, error, refresh } = useBilling();
  const invoices = useBillingInvoices(account?.hasCustomer ?? false);
  const actions = useBillingActions();
  const { phase, canceled } = useCheckoutReturn();
  const pending = usePendingPayment(account, plans);
  const [dialog, setDialog] = useState<BillingDialog>(null);

  const confirmCancel = async () => {
    // A refusal keeps the dialog open; the toast explains it and the owner can retry or keep.
    if (!(await actions.cancel())) return;
    setDialog(null);
    if (account?.currentPeriodEnd) {
      toast.success(`Your subscription ends on ${formatDateFull(account.currentPeriodEnd)}.`);
    }
  };

  const resume = async () => {
    const done = await actions.resume();
    if (done && account?.currentPeriodEnd) {
      toast.success(`Your subscription renews on ${formatDateFull(account.currentPeriodEnd)}.`);
    }
  };

  const changeOffer = dialog?.kind === "change" ? findOffer(plans, dialog.plan) : null;

  return (
    <>
      {overview && !canManage && (
        <Notice tone="neutral">Only the organization owner can change the plan.</Notice>
      )}

      <CheckoutReturnNotices phase={phase} canceled={canceled} onRefresh={() => void refresh()} />

      {isActivating(phase) ? (
        <ActivationCard />
      ) : !account || !usage ? (
        error && !loading ? (
          <Notice
            tone="danger"
            action={
              <Button variant="outline" size="sm" onClick={() => void refresh()}>
                Retry
              </Button>
            }
          >
            Billing could not be loaded.
          </Notice>
        ) : (
          <BillingSkeleton />
        )
      ) : (
        <>
          <AccountNotices
            account={account}
            plans={plans}
            usage={usage}
            canManage={canManage}
            portalBusy={actions.pendingAction === "portal"}
            onOpenPortal={() => void actions.openPortal()}
          />

          <PageSection title="Current plan">
            <CurrentPlanCard
              account={account}
              plans={plans}
              usage={usage}
              canManage={canManage}
              pendingAction={actions.pendingAction}
              onChangeSeats={() => setDialog({ kind: "change", plan: account.plan })}
              onCancel={() => setDialog({ kind: "cancel" })}
              onResume={() => void resume()}
              pending={{
                change: pending.change,
                paymentUrl: pending.paymentUrl,
                onFinishPayment: () => {
                  if (!pending.paymentUrl) return;
                  openInNewTab(pending.paymentUrl);
                  pending.watchPayment();
                },
                onKeepCurrentPlan: () => void pending.keepCurrentPlan(),
              }}
            />
          </PageSection>

          <PageSection title="Plans">
            <PlanTiles
              account={account}
              plans={plans}
              usage={usage}
              canManage={canManage}
              pendingAction={actions.pendingAction}
              onCheckout={(change) => void actions.checkout(change)}
              onSwitch={(plan) => setDialog({ kind: "change", plan })}
            />
          </PageSection>

          <PageSection
            title="Invoices"
            description={
              canManage && account.hasCustomer
                ? "Update the payment method, billing address and tax details in billing management."
                : undefined
            }
            actions={
              canManage && account.hasCustomer ? (
                <Button
                  variant="outline"
                  size="md"
                  onClick={() => void actions.openPortal()}
                  loading={actions.pendingAction === "portal"}
                  disabled={actions.pendingAction !== null}
                  data-testid="billing-manage"
                >
                  <CreditCard size={16} weight="duotone" />
                  Manage billing
                </Button>
              ) : undefined
            }
          >
            <InvoicesSection
              invoices={invoices.invoices}
              loading={invoices.loading}
              error={invoices.error}
              onRetry={() => void invoices.refresh()}
            />
          </PageSection>

          {changeOffer && (
            <SubscriptionChangeDialog
              account={account}
              offer={changeOffer}
              usage={usage}
              onClose={() => setDialog(null)}
              onPaymentOpened={pending.watchPayment}
            />
          )}

          <ConfirmDialog
            isOpen={dialog?.kind === "cancel"}
            onClose={() => setDialog(null)}
            onConfirm={() => void confirmCancel()}
            title="Cancel subscription?"
            confirmLabel="Cancel subscription"
            cancelLabel="Keep subscription"
            variant="danger"
            loading={actions.pendingAction === "cancel"}
            message={<CancelMessage account={account} plans={plans} />}
          />
        </>
      )}
    </>
  );
}

function CancelMessage({
  account,
  plans,
}: {
  account: BillingAccountInfo;
  plans: BillingPlanOfferInfo[];
}) {
  const end = account.currentPeriodEnd ? formatDateFull(account.currentPeriodEnd) : null;
  return (
    <div className="space-y-2">
      <p>
        {end
          ? `${planName(account.plan, plans)} stays active until ${end}. After that the organization moves to Free.`
          : "The subscription ends at the end of the billing period. After that the organization moves to Free."}
      </p>
      <p>Nobody is removed and no data is deleted.</p>
      <p>
        If the organization is then over the Free limits, members cannot invite people or upload
        files until it is back under them.
      </p>
    </div>
  );
}

function AccountNotices({
  account,
  plans,
  usage,
  canManage,
  portalBusy,
  onOpenPortal,
}: {
  account: BillingAccountInfo;
  plans: BillingPlanOfferInfo[];
  usage: BillingUsageInfo;
  canManage: boolean;
  portalBusy: boolean;
  onOpenPortal: () => void;
}) {
  const plan = planName(account.plan, plans);
  const payment = paymentNotice(account, plans);
  const portalAction =
    canManage && account.hasCustomer ? (
      <Button
        variant="default"
        size="md"
        onClick={onOpenPortal}
        loading={portalBusy}
        data-testid="billing-update-payment"
      >
        Update payment method
      </Button>
    ) : undefined;
  const askOwner = canManage ? "" : " Ask the organization owner to update the payment method.";

  return (
    <>
      {payment && (
        <Notice
          tone={payment.unpaid ? "danger" : "warning"}
          title={payment.title}
          action={portalAction}
          testId="billing-payment-notice"
        >
          {payment.detail}
          {askOwner}
        </Notice>
      )}
      {account.status === "incomplete" && (
        <Notice
          tone="warning"
          title="Payment not complete"
          action={portalAction}
          testId="billing-incomplete-notice"
        >
          The first payment needs another step before {plan} starts.
          {askOwner}
        </Notice>
      )}
      {isOverLimit(usage) && (
        <Notice tone="warning" title="Over the plan limits" testId="billing-over-limit">
          Nobody loses access. New invitations and uploads are paused until{" "}
          {canManage
            ? "you add seats or free up storage."
            : "the owner adds seats or storage is freed up."}
        </Notice>
      )}
    </>
  );
}

function ActivationCard() {
  return (
    <Card
      tone="surface"
      className="flex flex-col items-center gap-3 px-6 py-12 text-center"
      role="status"
      data-testid="billing-activating"
    >
      <span className="h-8 w-8 animate-spin rounded-full border-4 border-muted border-t-primary" />
      <h2 className="text-base font-semibold text-foreground">Activating your plan</h2>
      <p className="max-w-sm text-sm text-muted-foreground">
        Stripe is confirming your payment. This usually takes a few seconds.
      </p>
    </Card>
  );
}

function BillingSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <Card tone="surface" className="space-y-5 p-4 md:p-6">
        <div className="space-y-2">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-3 w-56" />
        </div>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-6">
          <div className="space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-2.5 w-full rounded-full" />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-2.5 w-full rounded-full" />
          </div>
        </div>
      </Card>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {[0, 1, 2].map((index) => (
          <Card key={index} tone="surface" className="space-y-3 p-4 md:p-5">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-7 w-16" />
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-3 w-40" />
            <Skeleton variant="rectangular" className="mt-4 h-8 w-full" />
          </Card>
        ))}
      </div>
    </div>
  );
}
