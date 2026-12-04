import type {
  AuthorSignals,
  Id,
  PostInput,
  ProfileField,
  ReviewContext,
  Settings
} from "./types.js";
import { categories, groups, posts, privileges, topics, user } from "./host.js";

export function remote(id: unknown): boolean {
  return typeof id === "string" && /^https?:\/\//i.test(id);
}

async function authorSignals(uid: Id | undefined): Promise<AuthorSignals> {
  const author = await user.getUserFields(uid, ["joindate", "postcount", "reputation"]);
  return {
    accountAgeDays: author?.joindate
      ? Math.max(0, Math.floor((Date.now() - Number(author.joindate)) / 86_400_000))
      : 0,
    postcount: Number(author?.postcount) || 0,
    reputation: Number(author?.reputation) || 0
  };
}

export async function context(uid: Id | undefined, data: PostInput): Promise<ReviewContext> {
  let cid = data.crosspostCid ?? data.cid;
  let title = data.title || "";
  let content = data.sourceContent || data.content || "";
  if (data.tid && (cid === undefined || cid === null || data.crosspostCid !== undefined)) {
    const topic = await topics.getTopicFields(data.tid, ["cid", "title", "mainPid"]);
    cid ??= topic.cid;
    if (data.crosspostCid !== undefined) {
      title = topic.title || "";
      const post = await posts.getPostFields(topic.mainPid, ["content", "sourceContent"]);
      content = post.sourceContent || post.content || "";
    }
  }
  const [category, author] = await Promise.all([
    categories.getCategoryField(cid, "name"),
    authorSignals(uid)
  ]);
  return {
    uid,
    cid: String(cid ?? ""),
    title: String(title),
    content: String(content),
    category: String(category || ""),
    author
  };
}

export async function profileContext(
  uid: Id,
  field: ProfileField,
  content: string
): Promise<ReviewContext> {
  return {
    kind: field,
    uid,
    cid: "",
    title: field === "aboutme" ? "User About Me" : "User Signature",
    content: String(content),
    category: "",
    author: await authorSignals(uid)
  };
}

export async function exempt(
  uid: Id | undefined,
  cid: Id | undefined,
  settings: Settings,
  kind: "new" | "edit" | "profile" = "new"
): Promise<boolean> {
  if (kind === "edit" && !settings.editEnabled) return true;
  if (kind === "profile" && !settings.profileEnabled) return true;
  if (kind !== "profile") {
    const enabled = kind === "edit" ? settings.editCids : settings.newPostCids;
    if (enabled.length && !enabled.map(String).includes(String(cid))) return true;
  }
  if (remote(uid)) return !settings.reviewRemote;
  if (Number(uid) <= 0) return false;
  const privileged =
    kind === "profile"
      ? (await user.isAdministrator(uid)) || (await user.isGlobalModerator(uid))
      : await privileges.categories.isAdminOrMod(cid, uid);
  return (
    privileged ||
    (settings.exemptGroups.length > 0 && (await groups.isMemberOfAny(uid, settings.exemptGroups)))
  );
}
