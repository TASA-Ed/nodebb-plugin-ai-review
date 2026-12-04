import type { NextFunction, Response } from "express";
import type {
  InitParams,
  NavigationItem,
  NodeBBRequest,
  NodeBBSocket,
  PendingType,
  PublicSettings,
  ReviewFilterType
} from "./types.js";
import { meta, nconf, privileges, routeHelpers, socketAdmin, socketPlugins, user } from "./host.js";
import * as audit from "./audit.js";
import * as classifier from "./classifier.js";
import * as pending from "./pending.js";
import * as settings from "./settings.js";
import { clampPage, isModerator, normalizeFilterType, parseHttpUrl } from "./util.js";

const VERDICT_TONES: Record<string, string> = {
  NORMAL: "text-bg-success",
  SUSPICIOUS: "text-bg-warning",
  ABNORMAL: "text-bg-danger",
  ERROR: "text-bg-danger"
};

const DISPLAY_FIELDS = [
  "id",
  "itemType",
  "field",
  "pid",
  "queueId",
  "uid",
  "cid",
  "username",
  "userslug",
  "since",
  "edited",
  "revision",
  "verdict",
  "score",
  "model",
  "ts",
  "title",
  "content",
  "previousContent",
  "kind",
  "action",
  "actorUid",
  "rolledBack"
] as const;

const historyEnabled = () =>
  ([true, 1, "1", "true", "on"] as unknown[]).includes(meta.config.enablePostHistory);

async function isAdminUid(uid: unknown): Promise<boolean> {
  return Number(uid) > 0 && (await user.isAdministrator(uid as string | number));
}

async function requireAdmin(req: NodeBBRequest, res: Response, next: NextFunction) {
  if (!(await isAdminUid(req.uid))) {
    return res.status(403).json({ error: "[[ai-review:not-allowed]]" });
  }
  next();
}

async function requireModerator(req: NodeBBRequest, res: Response, next: NextFunction) {
  if (!(await isModerator(req.uid))) {
    return res.status(403).json({ error: "[[ai-review:not-allowed]]" });
  }
  next();
}

function pagination(
  result: { page: number; pageCount: number },
  path: string,
  query: Record<string, string> = {}
) {
  const page = clampPage(result.page);
  const pageCount = Math.max(1, Number(result.pageCount) || 1);
  const urlFor = (target: number) => {
    const params = new URLSearchParams(query);
    params.set("page", String(target));
    return `${path}?${params.toString()}`;
  };
  return {
    page,
    pageCount,
    previous: page > 1 ? urlFor(page - 1) : "",
    next: page < pageCount ? urlFor(page + 1) : ""
  };
}

function displayRecord(record: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const field of DISPLAY_FIELDS) {
    if (record[field] !== undefined) out[field] = record[field];
  }
  const itemType =
    record.itemType === "aboutme" || record.itemType === "signature" || record.itemType === "edit"
      ? record.itemType
      : record.field === "aboutme" || record.field === "signature"
        ? record.field
        : record.pid !== undefined
          ? "edit"
          : undefined;
  if (itemType) {
    out.itemType = itemType;
    out.isEdit = itemType === "edit";
    out.isAboutMe = itemType === "aboutme";
    out.isSignature = itemType === "signature";
    out.isProfile = itemType === "aboutme" || itemType === "signature";
    out.targetId = itemType === "edit" ? String(record.pid ?? "") : String(record.uid ?? "");
    out.cardId = `${itemType}-${String(out.targetId)}`;
  }
  out.reasons = Array.isArray(record.reasons)
    ? record.reasons.map((r) => ({ text: String(r) }))
    : [];
  out.verdictClass = VERDICT_TONES[String(record.verdict)] ?? "text-bg-secondary";
  const date = new Date(Number(record.ts));
  const validDate = !Number.isNaN(date.getTime());
  out.date = validDate ? date.toISOString() : "";
  out.dateText = validDate ? date.toISOString().slice(0, 19).replace("T", " ") : "";
  out.postUrl = record.pid ? `/post/${encodeURIComponent(String(record.pid))}` : "";
  out.userUrl = record.userslug
    ? `/user/${encodeURIComponent(String(record.userslug))}`
    : record.uid !== undefined && record.uid !== ""
      ? `/uid/${encodeURIComponent(String(record.uid))}`
      : "";
  out.targetUrl = itemType === "edit" ? out.postUrl : out.userUrl;
  return out;
}

export async function renderAdmin(req: NodeBBRequest, res: Response) {
  const [safeSettings, stats, logs] = await Promise.all([
    settings.admin(),
    classifier.stats(),
    audit.list({ page: clampPage(req.query.page) })
  ]);
  const { apiKey: _secret, ...safe } = safeSettings;
  res.render("admin/plugins/ai-review", {
    title: "[[ai-review:title]]",
    settings: {
      ...safe,
      exemptGroups: (safe.exemptGroups || []).join(", "),
      newPostCids: (safe.newPostCids || []).join(", "),
      editCids: (safe.editCids || []).join(", ")
    },
    historyEnabled: historyEnabled(),
    stats: {
      total: stats.total,
      errors: stats.errors,
      errorRate: `${(Number(stats.errorRate || 0) * 100).toFixed(1)}%`
    },
    audit: {
      items: logs.items.map((item) => displayRecord(item as unknown as Record<string, unknown>)),
      ...pagination(logs, "/admin/plugins/ai-review")
    }
  });
}

export async function renderReview(req: NodeBBRequest, res: Response) {
  const [isAdmin, isGlobalMod] = await Promise.all([
    user.isAdministrator(req.uid),
    user.isGlobalModerator(req.uid)
  ]);
  const canModerateProfiles = isAdmin || isGlobalMod;
  let activeType = normalizeFilterType(req.query.type);
  if (!canModerateProfiles && (activeType === "aboutme" || activeType === "signature")) {
    activeType = "edit";
  }
  const result = await pending.list(req.uid, {
    page: clampPage(req.query.page),
    type: activeType
  });
  const allowed = await Promise.all(
    result.items.map((record) => {
      const isProfile =
        record.itemType === "aboutme" ||
        record.itemType === "signature" ||
        ("field" in record && (record.field === "aboutme" || record.field === "signature"));
      if (isProfile) return canModerateProfiles;
      return (
        canModerateProfiles ||
        privileges.categories.isAdminOrMod("cid" in record ? record.cid : undefined, req.uid)
      );
    })
  );
  const filterTypes: ReviewFilterType[] = canModerateProfiles
    ? ["all", "edit", "aboutme", "signature"]
    : ["all", "edit"];
  res.render("ai-review/review", {
    title: "[[ai-review:pending-reviews]]",
    items: result.items
      .filter((_record, i) => allowed[i])
      .map((item) => displayRecord(item as unknown as Record<string, unknown>)),
    ...pagination(result, "/ai-review", activeType === "all" ? {} : { type: activeType }),
    activeType,
    filters: filterTypes.map((type) => ({
      type,
      active: activeType === type,
      url: type === "all" ? "/ai-review" : `/ai-review?type=${type}`,
      isAll: type === "all",
      isEdit: type === "edit",
      isAboutMe: type === "aboutme",
      isSignature: type === "signature"
    })),
    canModerateProfiles,
    historyEnabled: historyEnabled(),
    isAdmin
  });
}

export const renderEdits = renderReview;

export async function save(
  socket: NodeBBSocket,
  data: unknown
): Promise<{ settings: PublicSettings }> {
  try {
    if (!(await isAdminUid(socket?.uid))) throw new Error("[[ai-review:not-allowed]]");
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("[[ai-review:invalid-settings]]");
    }
    await settings.save(data);
    const { apiKey: _secret, ...safe } = await settings.admin();
    return { settings: safe };
  } catch (caught) {
    const msg = caught instanceof Error ? caught.message : "";
    const known = [
      "[[ai-review:not-allowed]]",
      "[[ai-review:invalid-reviewer]]",
      "[[ai-review:invalid-settings]]"
    ];
    throw new Error(known.includes(msg) ? msg : "[[ai-review:save-error]]");
  }
}

export async function followAudit(
  socket: NodeBBSocket,
  data: unknown
): Promise<{ following: boolean }> {
  if (!(await isAdminUid(socket?.uid))) throw new Error("[[ai-review:not-allowed]]");
  const following = Boolean(
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>).follow
      : false
  );
  if (following) await socket.join?.(audit.AUDIT_FOLLOW_ROOM);
  else await socket.leave?.(audit.AUDIT_FOLLOW_ROOM);
  return { following };
}

function isValidTargetId(value: string): boolean {
  if (/^[1-9]\d*$/.test(value)) return true;
  return value.length <= 2048 && /^https?:\/\//.test(value) && parseHttpUrl(value) !== null;
}

export async function act(socket: NodeBBSocket, data: unknown): Promise<{ success: true }> {
  try {
    if (!socket?.uid || !(await isModerator(socket.uid))) {
      throw new Error("[[ai-review:not-allowed]]");
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("[[ai-review:invalid-action]]");
    }
    const payload = data as Record<string, unknown>;
    const rawType = payload.type;
    const itemType: PendingType | "" =
      rawType === undefined
        ? "edit"
        : rawType === "edit" || rawType === "aboutme" || rawType === "signature"
          ? rawType
          : "";
    if (!itemType) throw new Error("[[ai-review:invalid-action]]");

    const rawTarget =
      itemType === "edit" ? (payload.targetId ?? payload.pid) : (payload.targetId ?? payload.uid);
    const targetId =
      typeof rawTarget === "string" ||
      (typeof rawTarget === "number" && Number.isSafeInteger(rawTarget))
        ? String(rawTarget)
        : "";
    const { action, revision } = payload;
    const allowedActions =
      itemType === "edit" ? ["approve", "rollback", "delete"] : ["approve", "rollback", "clear"];

    if (
      !isValidTargetId(targetId) ||
      typeof action !== "string" ||
      !allowedActions.includes(action) ||
      typeof revision !== "string" ||
      !revision ||
      revision.length > 256
    ) {
      throw new Error("[[ai-review:invalid-action]]");
    }

    if (itemType === "edit") {
      await pending.act(targetId, action, socket.uid, revision);
    } else {
      await pending.actUnified(itemType, targetId, action, socket.uid, revision);
    }
    return { success: true };
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "";
    if (
      message === "[[ai-review:invalid-action]]" ||
      message === "[[ai-review:reviewer-unavailable]]"
    ) {
      throw new Error(message);
    }
    if (
      /stale|revision|conflict/i.test(message) ||
      (caught instanceof Error && "code" in caught && caught.code === "ESTALE")
    ) {
      throw new Error("[[ai-review:stale-revision]]");
    }
    if (/no-privileges|not-allowed|forbidden/i.test(message)) {
      throw new Error("[[ai-review:not-allowed]]");
    }
    if (/not-found|no-post|no-pending/i.test(message)) {
      throw new Error("[[ai-review:not-found]]");
    }
    if (/history/i.test(message)) {
      throw new Error("[[ai-review:history-required]]");
    }
    throw new Error("[[ai-review:action-error]]");
  }
}

export function init({ router, middleware }: InitParams): void {
  const adminGuard = routeHelpers.tryRoute(requireAdmin);
  const moderatorGuard = routeHelpers.tryRoute(requireModerator);
  routeHelpers.setupAdminPageRoute(
    router,
    "/admin/plugins/ai-review",
    [middleware.ensureLoggedIn, adminGuard],
    renderAdmin
  );
  for (const path of ["/ai-review", "/ai-review/edits"]) {
    routeHelpers.setupPageRoute(
      router,
      path,
      [middleware.ensureLoggedIn, moderatorGuard],
      renderReview
    );
  }
  socketAdmin.plugins.saveAiReview = save;
  socketAdmin.plugins.aiReviewFollowAudit = followAudit;
  socketPlugins.aiReview = { act };
}

export function addNavigation<T extends { plugins: NavigationItem[] }>(data: T): T {
  data.plugins.push({
    route: "/plugins/ai-review",
    icon: "fa-shield",
    name: "[[ai-review:title]]"
  });
  return data;
}

export async function addModerationNavigation<
  T extends { req: NodeBBRequest; templateData: { navigation?: NavigationItem[] } }
>(data: T): Promise<T> {
  if (await isModerator(data.req.uid)) {
    const navigation = (data.templateData.navigation ??= []);
    const route = `${nconf.get("relative_path") || ""}/ai-review`;
    if (!navigation.some((item) => item.route === route)) {
      navigation.push({
        route,
        title: "[[ai-review:pending-reviews]]",
        text: "[[ai-review:pending-reviews]]",
        iconClass: "fa-shield",
        enabled: true
      });
    }
  }
  return data;
}
