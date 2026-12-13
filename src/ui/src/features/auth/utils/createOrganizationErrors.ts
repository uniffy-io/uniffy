import { Code, type ConnectError } from "@connectrpc/connect";
import { decodeErrorReason } from "@/config/api";
import {
  FREE_ORG_LIMIT_MESSAGE,
  FREE_ORG_LIMIT_REASON,
  friendlyErrorMessage,
} from "@/config/errorMessages";
import { fieldErrorFor } from "@/features/auth/utils/fieldErrors";

const FIELDS = ["name", "slug"] as const;

export const CREATION_NOT_ALLOWED_MESSAGE =
  "Organization creation is not allowed for this account.";

export interface CreateOrganizationErrors {
  name?: string;
  slug?: string;
  form?: string;
}

/** Places a refused create on the field its message names, or on the form for policy and limits. */
export function createOrganizationErrors(error: ConnectError): CreateOrganizationErrors | null {
  if (decodeErrorReason(error) === FREE_ORG_LIMIT_REASON) return { form: FREE_ORG_LIMIT_MESSAGE };
  const placed = fieldErrorFor(error, FIELDS);
  if (placed) return { [placed.field]: placed.message };
  if (error.code === Code.PermissionDenied) return { form: CREATION_NOT_ALLOWED_MESSAGE };
  if (error.code === Code.ResourceExhausted) {
    const message = friendlyErrorMessage(error.message);
    return message ? { form: message } : null;
  }
  return null;
}
