export interface MailboxAutomationStatus {
  revision: number;
  ready: boolean;
  readEnabled: boolean;
  cleanupEnabled: boolean;
  pausedReason: string | null;
  intervalMinutes: number;
  retentionDays: number;
  cleanupTime: string;
  usage: { bytes: number; limitBytes: number };
  nextReadAt: string | null;
  nextCleanupAt: string | null;
}
export interface MailboxCleanupPreview {
  orphaned?:number;
  eligible: number;
  protected: number;
  bytes: number;
  retentionDays: number;
  token: string;
}
export interface MailboxRun {
  id: string;
  kind: "read" | "cleanup";
  trigger: "manual" | "scheduled";
  status: string;
  startedAt: string;
  finishedAt: string | null;
  counts: Record<string, number | boolean>;
  message: string | null;
  actorName?: string | null;
}
export interface MailboxAutomationUpdate {
  expectedRevision: number;
  readEnabled: boolean;
  cleanupEnabled: boolean;
  previewToken?: string;
}
