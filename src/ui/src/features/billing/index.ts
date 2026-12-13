export { billingApi } from "@/features/billing/api/billingApi";

export {
  useBilling,
  useBillingActions,
  useBillingInvoices,
  useBillingRole,
  useBillingSummary,
} from "@/features/billing/hooks/useBilling";
export type { BillingSummaryAudience } from "@/features/billing/hooks/useBilling";
export { useBillingEnabled } from "@/features/billing/hooks/useBillingEnabled";
export { useSubscriptionPreview } from "@/features/billing/hooks/useSubscriptionPreview";

export {
  billingReducer,
  initialBillingState,
  redirectAbandoned,
  selectBillingEnabled,
  selectBillingOverview,
} from "@/features/billing/store/billingSlice";
export type { BillingAction, BillingState } from "@/features/billing/store/billingSlice";

export {
  cancelSubscription,
  confirmCheckout,
  createPortalSession,
  discardPendingChange,
  fetchBilling,
  fetchBillingEnabled,
  fetchInvoices,
  previewSubscriptionChange,
  resolveBillingEnabled,
  resumeSubscription,
  startCheckout,
  updateSubscription,
} from "@/features/billing/store/billingThunks";

export { BILLING_ERROR_REASONS, billingRejection } from "@/features/billing/utils/billingErrors";
export { BILLING_PATH } from "@/features/billing/utils/paths";
export { clampSeats, seatBounds, seatRefusal } from "@/features/billing/utils/seats";
export {
  compActive,
  findOffer,
  hasLiveSubscription,
  holdsPlan,
  isOverLimit,
  isOverMemberLimit,
  isOverStorageLimit,
  monthlyTotal,
  needsPaymentAttention,
  paymentNotice,
  planName,
  STATUS_LABEL,
  STATUS_TONE,
} from "@/features/billing/utils/subscription";

export type {
  BillingAccountInfo,
  BillingInvoiceInfo,
  BillingInvoiceStatusId,
  BillingOverview,
  BillingPlanId,
  BillingPlanOfferInfo,
  BillingStatusId,
  BillingUsageInfo,
  CheckoutRequest,
  CheckoutReturnId,
  PaymentHoldInfo,
  PaymentIssueId,
  SubscriptionChange,
  SubscriptionPreviewInfo,
  SubscriptionUpdateResult,
} from "@/features/billing/types/billing";
