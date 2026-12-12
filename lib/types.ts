import type { NextFunction, Request, Response } from "express";

export type Id = string | number;
export type VerdictName = "NORMAL" | "SUSPICIOUS" | "ABNORMAL" | "ERROR";
export type ReviewContentKind = "post" | "aboutme" | "signature";
export type ProfileField = "aboutme" | "signature";
export type PendingType = "edit" | ProfileField;
export type ReviewFilterType = "all" | PendingType;
export type SuspiciousAction = "keep" | "rollback";

export interface ProviderVerdict {
  verdict: Exclude<VerdictName, "ERROR">;
  score: number;
  reasons: string[];
  categories: string[];
}

export interface Verdict extends Omit<ProviderVerdict, "verdict"> {
  verdict: VerdictName;
  model: string;
}

export interface Settings {
  endpoint: string;
  model: string;
  apiKey: string;
  suspiciousThreshold: number;
  abnormalThreshold: number;
  scoreCorrection: boolean;
  timeoutMs: number;
  maxConcurrency: number;
  cacheHours: number;
  debounceSeconds: number;
  reviewerUid: number;
  editEnabled: boolean;
  profileEnabled: boolean;
  suspiciousEditAction: SuspiciousAction;
  suspiciousProfileAction: SuspiciousAction;
  exemptGroups: string[];
  newPostCids: string[];
  editCids: string[];
  reviewRemote: boolean;
  promptVersion: string;
}

export type PublicSettings = Omit<Settings, "apiKey"> & {
  apiKeyConfigured: boolean;
  apiKey?: never;
};

export interface PostInput {
  uid?: Id;
  pid?: Id;
  tid?: Id;
  cid?: Id;
  crosspostCid?: Id;
  title?: string;
  content?: string;
  sourceContent?: string;
  fromQueue?: boolean;
}

export interface AuthorSignals {
  accountAgeDays: number;
  postcount: number;
  reputation: number;
}

export interface ReviewContext extends PostInput {
  kind?: ReviewContentKind;
  category: string;
  author: AuthorSignals;
}

export interface ModerationInput {
  kind?: ReviewContentKind;
  uid: Id | null;
  cid: Id | null;
  title: string;
  content: string;
  category: string;
  author: { accountAgeDays: number | null; postcount: number | null; reputation: number | null };
}

export interface BaseSnapshot {
  uid: Id;
  editorUid: Id;
  content: string;
  revision: string;
}

export interface Snapshot extends BaseSnapshot {
  pid: Id;
  tid: Id;
  cid: Id;
  edited: number;
  title: string;
  tags: string[];
}

export interface ProfileSnapshot extends BaseSnapshot {
  field: ProfileField;
  username: string;
  userslug: string;
}

export interface ReviewState {
  generation: string;
  due: number;
  retries: number;
  editorUid: Id;
  claim?: { token: string; until: number };
}

export interface EditState extends ReviewState {
  since: number;
}

export interface ProfileState extends ReviewState {
  previousContent: string;
}

export interface BasePending extends Omit<Verdict, "categories"> {
  itemType?: PendingType;
  uid: Id;
  editorUid?: Id;
  content: string;
  revision: string;
  categories?: string[];
  ts: number;
  reviewedRevision?: string;
  rollbackFailure?: string;
  rolledBack?: boolean;
  generation?: string;
  claim?: string;
}

export interface PendingRecord extends BasePending {
  pid: Id;
  tid: Id;
  cid: Id;
  edited: number;
  title: string;
  tags: string[];
  since: number;
}

export interface PendingProfileRecord extends BasePending {
  itemType: ProfileField;
  field: ProfileField;
  username: string;
  userslug: string;
  previousContent: string;
}

export type UnifiedPendingRecord = (PendingRecord & { itemType: "edit" }) | PendingProfileRecord;

export type RestoreResult<S = Snapshot, R extends string = string> =
  | { restored: true; snapshot: S; reason?: never }
  | { restored: false; snapshot: S | null; reason: R };

export type EditRestoreReason =
  | "stale-edit"
  | "history-unavailable"
  | "reviewer-unavailable"
  | "restore-failed";
export type ProfileRestoreReason = "stale-edit" | "restore-failed";

export interface AuditFields {
  pid?: Id;
  queueId?: Id;
  uid?: Id;
  cid?: Id;
  kind?: string;
  verdict?: VerdictName;
  model?: string;
  action?: string;
  actorUid?: Id;
  revision?: string;
  score?: unknown;
  reasons?: unknown;
}

export interface AuditEntry {
  id: string;
  ts: number;
  score: number;
  reasons: string[];
  pid?: string;
  queueId?: string;
  uid?: string;
  cid?: string;
  kind?: string;
  verdict?: string;
  model?: string;
  action?: string;
  actorUid?: string;
  revision?: string;
}

export interface Page<T> {
  items: T[];
  page: number;
  pageCount: number;
}

export interface PageOptions {
  page?: unknown;
  type?: unknown;
}

export interface Lease {
  assertOwned(): Promise<void>;
}

export type SlotResult<T> = { acquired: false } | { acquired: true; value: T };

export interface QueueItem {
  id?: Id;
  uid: Id;
  pid?: Id;
  type?: string;
  data: PostInput;
  aiReview?: string | Verdict | null;
  aiReviewPending?: string;
  aiReviewNativeQueue?: string;
  aiReviewRemoteTid?: string;
}

export interface QueuePayload extends QueueItem {
  shouldQueue?: boolean;
}

export interface QueueActionPayload {
  data: QueueItem;
}

export interface RemotePost extends PostInput {
  uid: Id;
}

export interface EditHook {
  post: PostInput & {
    changed?: boolean;
    edited?: number | string;
    topic?: { renamed?: boolean; tagsupdated?: boolean; cid?: Id };
  };
  uid: Id;
}

export interface ProfileUpdateHook {
  uid: Id;
  data?: { uid?: Id; aboutme?: string; signature?: string; [key: string]: unknown };
  fields?: string[];
  oldData?: Record<string, unknown>;
}

export interface Database {
  client: {
    set(key: string, value: string, options: { NX: true; PX: number }): Promise<string | null>;
    eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
    collection(name: string): {
      updateOne(
        filter: { _id: string; owner?: string; expires?: { $lte?: Date; $gt?: Date } },
        update: { $set: { owner?: string; expires: Date } },
        options?: { upsert: boolean }
      ): Promise<{ modifiedCount: number; upsertedCount: number; matchedCount: number }>;
      deleteOne(filter: { _id: string; owner?: string }): Promise<unknown>;
    };
    query(sql: string, params?: (string | number)[]): Promise<{ rowCount: number | null }>;
  };
  objectCache?: { del(key: string): void };
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  delete(key: string): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
  getObject<T extends object>(key: string): Promise<T | null>;
  getObjects<T extends object>(keys: string[]): Promise<(T | null)[]>;
  setObject(key: string, value: object): Promise<unknown>;
  setObjectField(key: string, field: string, value: unknown): Promise<unknown>;
  deleteObjectField?(key: string, field: string): Promise<unknown>;
  sortedSetAdd(key: string, score: number, value: Id): Promise<unknown>;
  sortedSetRemove(key: string, value: Id): Promise<unknown>;
  sortedSetCard(key: string): Promise<number>;
  sortedSetCount(key: string, min: number, max: number): Promise<number>;
  sortedSetScore(key: string, value: Id): Promise<string | number | null>;
  getSortedSetRevRange(key: string, start: number, stop: number): Promise<string[]>;
  getSortedSetRangeByScore(
    key: string,
    start: number,
    count: number,
    min: string | number,
    max: number
  ): Promise<string[]>;
}

export interface PostData extends PostInput {
  pid: Id;
  tid: Id;
  uid: Id;
  editor?: Id;
  edited?: string | number;
  deleted?: string | number | boolean;
}

export interface TopicData {
  cid: Id;
  title?: string;
  mainPid: Id;
  tags?: (string | { value: string })[];
  deleted?: string | number | boolean;
}

export interface PostEditResult {
  post: { edited?: string | number };
  topic?: { tags?: unknown[] };
}

export type NodeBBRequest = Request<Record<string, string>, unknown, Record<string, unknown>> & {
  uid: Id;
};
export type NodeBBHandler = (req: NodeBBRequest, res: Response, next: NextFunction) => unknown;
export interface NodeBBSocket {
  uid: Id;
  join?(room: string): Promise<void> | void;
  leave?(room: string): Promise<void> | void;
}
export type NodeBBSocketHandler<T> = (socket: NodeBBSocket, data: unknown) => Promise<T>;
export interface NodeBBMiddleware {
  ensureLoggedIn: NodeBBHandler;
  authenticateRequest: NodeBBHandler;
  applyCSRF: NodeBBHandler;
}
export interface NodeBBRouter {
  post(path: string, ...handlers: NodeBBHandler[]): unknown;
}
export interface InitParams {
  router: NodeBBRouter;
  middleware: NodeBBMiddleware;
}
export interface NavigationItem {
  route: string;
  title?: string;
  text?: string;
  name?: string;
  icon?: string;
  iconClass?: string;
  enabled?: boolean;
}

export interface HostModules {
  db: Database;
  cache: { del(key: string): void };
  meta: {
    settings: {
      get(name: string): Promise<Record<string, unknown> | null>;
      set(name: string, value: object, invalidate: boolean): Promise<unknown>;
    };
    config: { enablePostHistory?: unknown };
  };
  user: {
    isAdministrator(uid: Id | undefined): Promise<boolean>;
    isGlobalModerator(uid: Id | undefined): Promise<boolean>;
    getModeratedCids(uid: Id): Promise<Id[]>;
    getUserFields(
      uid: Id | undefined,
      fields: string[]
    ): Promise<{
      uid?: Id;
      username?: string;
      userslug?: string;
      aboutme?: string;
      signature?: string;
      joindate?: number | string;
      postcount?: number | string;
      reputation?: number | string;
    } | null>;
    setUserField(uid: Id, field: string, value: unknown): Promise<unknown>;
  };
  groups: {
    GLOBAL_MODERATORS?: string;
    isMemberOfAny(uid: Id | undefined, groups: string[]): Promise<boolean>;
  };

  categories: {
    getCategoryField(cid: Id | undefined, field: string): Promise<unknown>;
    getModerators(cid: Id): Promise<{ uid: Id }[]>;
  };
  topics: {
    getTopicFields(tid: Id | undefined, fields: string[]): Promise<TopicData>;
    getTopicField(tid: Id | undefined, field: "cid"): Promise<Id | undefined>;
  };
  posts: {
    getPostData(pid: Id): Promise<PostData | null>;
    getPostFields(pid: Id, fields: string[]): Promise<PostInput>;
    addToQueue(post: PostInput): Promise<unknown>;
    getFromQueue(id: Id): Promise<QueueItem | null>;
    submitFromQueue(id: Id): Promise<QueueItem | null>;
    removeFromQueue(id: Id): Promise<QueueItem | null>;
    edit(post: {
      pid: Id;
      uid: Id;
      content: string;
      title: string;
      tags: string[];
    }): Promise<PostEditResult>;
    diffs: {
      list(pid: Id): Promise<(string | number)[]>;
      get(pid: Id, timestamp: number): Promise<{ tags?: string }[]>;
      restore(pid: Id, timestamp: number, uid: Id): Promise<PostEditResult>;
    };
    tools: { delete(uid: Id, pid: Id): Promise<unknown> };
  };
  privileges: {
    categories: { isAdminOrMod(cid: Id | undefined, uid: Id | undefined): Promise<boolean> };
    posts: { canEdit(pid: Id, uid: Id): Promise<{ flag: boolean }> };
  };
  notifications: {
    create(input: {
      nid: string;
      type: string;
      pid?: Id;
      tid?: Id;
      bodyShort: string;
      bodyLong: string;
      path: string;
      from: Id;
    }): Promise<Record<string, unknown>>;
    push(notification: Record<string, unknown>, uids: Id[]): Promise<unknown>;
    pushGroups(notification: Record<string, unknown>, groups: string[]): Promise<unknown>;
  };
  routeHelpers: {
    tryRoute(handler: NodeBBHandler): NodeBBHandler;
    setupAdminPageRoute(
      router: NodeBBRouter,
      path: string,
      guards: NodeBBHandler[],
      handler: NodeBBHandler
    ): void;
    setupPageRoute(
      router: NodeBBRouter,
      path: string,
      guards: NodeBBHandler[],
      handler: NodeBBHandler
    ): void;
  };
  middleware: NodeBBMiddleware;
  helpers: Record<string, unknown>;
  socketIO: {
    in(room: string): { emit(event: string, data: unknown): void } | undefined;
  };
  socketAdmin: {
    plugins: {
      saveAiReview?: NodeBBSocketHandler<{ settings: PublicSettings }>;
      aiReviewFollowAudit?: NodeBBSocketHandler<{ following: boolean }>;
    };
  };
  socketPlugins: { aiReview?: { act: NodeBBSocketHandler<{ success: true }> } };
  nconf: { get(key: string): unknown };
  winston: { warn(message: string): void };
}

export interface NodeBBHost {
  require(name: string): unknown;
}
