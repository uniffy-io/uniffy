import { createClient } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { transport } from "@/config/api";
import {
  BillingService,
  CancelSubscriptionRequestSchema,
  ConfirmCheckoutRequestSchema,
  CreatePortalSessionRequestSchema,
  DiscardPendingChangeRequestSchema,
  GetBillingRequestSchema,
  ListInvoicesRequestSchema,
  PreviewSubscriptionChangeRequestSchema,
  ResumeSubscriptionRequestSchema,
  StartCheckoutRequestSchema,
  UpdateSubscriptionRequestSchema,
} from "@uniffy/proto/billing/v1/billing_pb";

const billingClient = createClient(BillingService, transport);

export const billingApi = {
  getBilling: async (request: MessageInitShape<typeof GetBillingRequestSchema>) => {
    return billingClient.getBilling(request);
  },

  startCheckout: async (request: MessageInitShape<typeof StartCheckoutRequestSchema>) => {
    return billingClient.startCheckout(request);
  },

  confirmCheckout: async (request: MessageInitShape<typeof ConfirmCheckoutRequestSchema>) => {
    return billingClient.confirmCheckout(request);
  },

  previewSubscriptionChange: async (
    request: MessageInitShape<typeof PreviewSubscriptionChangeRequestSchema>,
  ) => {
    return billingClient.previewSubscriptionChange(request);
  },

  updateSubscription: async (request: MessageInitShape<typeof UpdateSubscriptionRequestSchema>) => {
    return billingClient.updateSubscription(request);
  },

  discardPendingChange: async (
    request: MessageInitShape<typeof DiscardPendingChangeRequestSchema>,
  ) => {
    return billingClient.discardPendingChange(request);
  },

  cancelSubscription: async (request: MessageInitShape<typeof CancelSubscriptionRequestSchema>) => {
    return billingClient.cancelSubscription(request);
  },

  resumeSubscription: async (request: MessageInitShape<typeof ResumeSubscriptionRequestSchema>) => {
    return billingClient.resumeSubscription(request);
  },

  createPortalSession: async (
    request: MessageInitShape<typeof CreatePortalSessionRequestSchema>,
  ) => {
    return billingClient.createPortalSession(request);
  },

  listInvoices: async (request: MessageInitShape<typeof ListInvoicesRequestSchema>) => {
    return billingClient.listInvoices(request);
  },
};
