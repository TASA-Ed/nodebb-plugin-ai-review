declare const ajaxify: {
  refresh(): void;
  data?: {
    audit?: { page?: number };
  };
};

declare const config: {
  relative_path?: string;
};

interface AuditSocketPayload {
  id?: string;
  ts: number;
  score: number;
  reasons: string[];
  pid?: string;
  uid?: string;
  queueId?: string;
  kind?: string;
  verdict?: string;
  model?: string;
  action?: string;
  actorUid?: string;
}

declare const socket: {
  emit(
    event: "admin.plugins.saveAiReview",
    data: Record<string, unknown>,
    callback: (
      error: { message: string } | null,
      result?: { settings: { apiKeyConfigured: boolean } }
    ) => void
  ): void;
  emit(
    event: "admin.plugins.aiReviewFollowAudit",
    data: { follow: boolean },
    callback?: (error: { message: string } | null, result?: { following: boolean }) => void
  ): void;
  emit(
    event: "plugins.aiReview.act",
    data: { type?: string; targetId?: string; pid?: string; action: string; revision?: string },
    callback: (error: { message: string } | null, result?: { success: boolean }) => void
  ): void;
  on(event: "event:ai-review.audit", handler: (entry: AuditSocketPayload) => void): void;
  off(event: "event:ai-review.audit", handler: (entry: AuditSocketPayload) => void): void;
  on(event: "reconnected", handler: () => void): void;
  off(event: "reconnected", handler: () => void): void;
};

declare module "translator" {
  export function translate(text: string): Promise<string>;
}

declare module "modals" {
  export function confirm(message: string, callback: (confirmed: boolean) => void): void;
}

declare module "hooks" {
  export function on(event: string, handler: () => void): void;
  export function off(event: string, handler: () => void): void;
}
