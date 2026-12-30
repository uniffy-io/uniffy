import { useCallback, useMemo } from "react";
import { useAppSelector } from "@/app/hooks";
import { notificationsApi } from "@/features/notifications/api/notificationsApi";
import {
  createPushSubscription,
  isPushSupported,
  MissingPushConfigurationError,
} from "@/features/notifications/utils/pushRegistration";

function getPermissionState(): NotificationPermission | "unsupported" {
  if (!isPushSupported()) return "unsupported";
  return Notification.permission;
}

export interface SubscribeResult {
  success: boolean;
  error?: string;
}

export interface UsePushSubscriptionResult {
  subscribe: () => Promise<SubscribeResult>;
  unsubscribe: () => Promise<boolean>;
  permissionState: NotificationPermission | "unsupported";
  isSupported: boolean;
}

export function usePushSubscription(): UsePushSubscriptionResult {
  const userId = useAppSelector((state) => state.auth.user?.id);
  const permissionState = useMemo(() => getPermissionState(), []);
  const isSupported = useMemo(() => isPushSupported(), []);

  const subscribe = useCallback(async (): Promise<SubscribeResult> => {
    if (!isPushSupported())
      return {
        success: false,
        error: "Push notifications are not supported in this browser.",
      };
    if (!userId) return { success: false, error: "Sign in to enable notifications." };

    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        return { success: false, error: "Notification permission was denied." };
      }

      await createPushSubscription(userId);

      return { success: true };
    } catch (error) {
      console.error("[usePushSubscription] subscribe failed:", error);

      if (error instanceof MissingPushConfigurationError)
        return { success: false, error: error.message };
      if (error instanceof DOMException && error.name === "AbortError") {
        return {
          success: false,
          error:
            "Push service registration failed. Your browser may block push services. Check your browser privacy settings.",
        };
      }
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        return { success: false, error: "Notification permission was denied." };
      }

      return {
        success: false,
        error: "Could not enable notifications. Please try again later.",
      };
    }
  }, [userId]);

  const unsubscribe = useCallback(async (): Promise<boolean> => {
    if (!isPushSupported()) return false;

    try {
      const registration = await navigator.serviceWorker.getRegistration("/");
      if (!registration) return false;

      const subscription = await registration.pushManager.getSubscription();
      if (!subscription) return false;

      const endpoint = subscription.endpoint;

      await subscription.unsubscribe();
      await notificationsApi.unregisterPushSubscription({ endpoint });

      return true;
    } catch (error) {
      console.error("[usePushSubscription] unsubscribe failed:", error);
      return false;
    }
  }, []);

  return { subscribe, unsubscribe, permissionState, isSupported };
}
