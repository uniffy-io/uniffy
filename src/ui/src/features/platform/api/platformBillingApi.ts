import { createClient } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { transport } from "@/config/api";
import {
  ClearCompPlanRequestSchema,
  ClearCustomPriceRequestSchema,
  ClearSpecialTermsRequestSchema,
  ListBillingAccountsRequestSchema,
  MoveAllToCurrentPriceRequestSchema,
  MoveToCurrentPriceRequestSchema,
  PlatformBillingService,
  PublishPlanTermsRequestSchema,
  SetCompPlanRequestSchema,
  SetCustomPriceRequestSchema,
  SetSpecialTermsRequestSchema,
} from "@uniffy/proto/superadmin/v1/platform_billing_pb";

const billingClient = createClient(PlatformBillingService, transport);

export const platformBillingApi = {
  list: async (request: MessageInitShape<typeof ListBillingAccountsRequestSchema>) =>
    billingClient.listBillingAccounts(request),

  setComp: async (request: MessageInitShape<typeof SetCompPlanRequestSchema>) =>
    billingClient.setCompPlan(request),

  clearComp: async (request: MessageInitShape<typeof ClearCompPlanRequestSchema>) =>
    billingClient.clearCompPlan(request),

  listPlanTerms: async () => billingClient.listPlanTerms({}),

  publishPlanTerms: async (request: MessageInitShape<typeof PublishPlanTermsRequestSchema>) =>
    billingClient.publishPlanTerms(request),

  setSpecialTerms: async (request: MessageInitShape<typeof SetSpecialTermsRequestSchema>) =>
    billingClient.setSpecialTerms(request),

  clearSpecialTerms: async (request: MessageInitShape<typeof ClearSpecialTermsRequestSchema>) =>
    billingClient.clearSpecialTerms(request),

  setCustomPrice: async (request: MessageInitShape<typeof SetCustomPriceRequestSchema>) =>
    billingClient.setCustomPrice(request),

  clearCustomPrice: async (request: MessageInitShape<typeof ClearCustomPriceRequestSchema>) =>
    billingClient.clearCustomPrice(request),

  moveToCurrentPrice: async (request: MessageInitShape<typeof MoveToCurrentPriceRequestSchema>) =>
    billingClient.moveToCurrentPrice(request),

  moveAllToCurrentPrice: async (
    request: MessageInitShape<typeof MoveAllToCurrentPriceRequestSchema>,
  ) => billingClient.moveAllToCurrentPrice(request),
};
