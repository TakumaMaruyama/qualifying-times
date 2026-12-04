import type { Pool } from "pg";

export type NotificationResult = {
  status: "disabled" | "sent" | "pending" | "busy" | "deferred";
  sent: number;
  pending: number;
};

export function isMonitorNotificationConfigured(): boolean;

export function sendMonitorNotifications(pool: Pool, options?: {
  fetcher?: typeof fetch;
  endpoint?: string;
  sourceIds?: string[];
  now?: () => number;
}): Promise<NotificationResult>;
