import { meta, user } from "./host.js";
import type { PublicSettings, Settings, SuspiciousAction } from "./types.js";
import { parseHttpUrl } from "./util.js";

export const defaults: Readonly<Settings> = Object.freeze({
  endpoint: "",
  model: "",
  apiKey: "",
  suspiciousThreshold: 0.5,
  abnormalThreshold: 0.85,
  scoreCorrection: false,
  timeoutMs: 8000,
  maxConcurrency: 8,
  cacheHours: 24,
  debounceSeconds: 60,
  reviewerUid: 0,
  editEnabled: true,
  profileEnabled: true,
  suspiciousEditAction: "keep",
  suspiciousProfileAction: "keep",
  exemptGroups: [],
  newPostCids: [],
  editCids: [],
  reviewRemote: false,
  promptVersion: "1"
});

const SWITCHES = ["scoreCorrection", "editEnabled", "profileEnabled", "reviewRemote"] as const;
const LISTS = ["exemptGroups", "newPostCids", "editCids"] as const;
const NUMERIC_SPECS = {
  suspiciousThreshold: { min: 0, max: 1, int: false },
  abnormalThreshold: { min: 0, max: 1, int: false },
  timeoutMs: { min: 100, max: 120_000, int: true },
  maxConcurrency: { min: 1, max: 128, int: true },
  cacheHours: { min: 0, max: 8760, int: false },
  debounceSeconds: { min: 0, max: 3600, int: false },
  reviewerUid: { min: 0, max: Number.MAX_SAFE_INTEGER, int: true }
} as const;

type NumericKey = keyof typeof NUMERIC_SPECS;

function fail(): never {
  throw new Error("[[ai-review:invalid-settings]]");
}
const toBool = (v: unknown): boolean =>
  v === true || v === 1 || v === "1" || v === "true" || v === "on";
function toList(value: unknown): string[] {
  let items: unknown = value;
  if (typeof items === "string") {
    if (items.trim().startsWith("[")) {
      try {
        items = JSON.parse(items);
      } catch {
        fail();
      }
    } else {
      items = items.split(/[\n,]/);
    }
  }
  if (!Array.isArray(items) || items.some((v) => typeof v !== "string" && typeof v !== "number")) {
    fail();
  }
  return [...new Set(items.map((v: string | number) => String(v).trim()).filter(Boolean))];
}

function toNumber(value: unknown, { min, max, int }: { min: number; max: number; int: boolean }) {
  if (value === "" || value === null || typeof value === "boolean") fail();
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) fail();
  return n;
}

function toAction(value: unknown): SuspiciousAction {
  return value === "keep" || value === "rollback" ? value : fail();
}

function toTrimmedString(value: unknown, maxLen: number, required = false): string {
  if (typeof value !== "string") fail();
  const trimmed = (value as string).trim();
  if ((required && !trimmed) || trimmed.length > maxLen) fail();
  return trimmed;
}

function validateCids(cids: string[]): string[] {
  for (const cid of cids) {
    const isLocal = cid === "-1" || (/^[1-9]\d*$/.test(cid) && Number.isSafeInteger(Number(cid)));
    if (!isLocal && !parseHttpUrl(cid)) fail();
  }
  return cids;
}

const redact = ({ apiKey, ...safe }: Settings): PublicSettings => ({
  ...safe,
  apiKeyConfigured: Boolean(apiKey)
});

export async function load(): Promise<Settings> {
  const stored = (await meta.settings.get("ai-review")) || {};
  const pick = <K extends keyof Settings>(k: K): unknown => stored[k] ?? defaults[k];
  const out: Settings = {
    ...defaults,
    endpoint: String(pick("endpoint")),
    model: String(pick("model")),
    apiKey: String(pick("apiKey")),
    promptVersion: String(pick("promptVersion")),
    suspiciousEditAction: pick("suspiciousEditAction") === "rollback" ? "rollback" : "keep",
    suspiciousProfileAction: pick("suspiciousProfileAction") === "rollback" ? "rollback" : "keep"
  };
  for (const k of SWITCHES) out[k] = toBool(pick(k));
  for (const k of LISTS) out[k] = toList(pick(k));
  for (const k of Object.keys(NUMERIC_SPECS) as NumericKey[]) out[k] = Number(pick(k));
  return out;
}

export async function admin(): Promise<PublicSettings> {
  return redact(await load());
}

export async function save(value: unknown): Promise<PublicSettings> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail();
  const input = value as Record<string, unknown>;
  const prev = await load();
  const pick = <K extends keyof Settings>(k: K): unknown =>
    Object.hasOwn(input, k) ? input[k] : prev[k];

  const endpointRaw = toTrimmedString(pick("endpoint"), 2048);
  const endpointUrl = endpointRaw ? parseHttpUrl(endpointRaw, { allowQueryHash: false }) : null;
  if (endpointRaw && !endpointUrl) fail();

  if (Object.hasOwn(input, "apiKey") && typeof input.apiKey !== "string") fail();
  const apiKey = toBool(input.clearApiKey)
    ? ""
    : typeof input.apiKey === "string" && input.apiKey.trim()
      ? input.apiKey.trim()
      : prev.apiKey;

  const next: Settings = {
    endpoint: endpointUrl ? endpointUrl.href.replace(/\/+$/, "") : "",
    model: toTrimmedString(pick("model"), 256),
    apiKey,
    promptVersion: toTrimmedString(pick("promptVersion"), 128, true),
    suspiciousThreshold: toNumber(pick("suspiciousThreshold"), NUMERIC_SPECS.suspiciousThreshold),
    abnormalThreshold: toNumber(pick("abnormalThreshold"), NUMERIC_SPECS.abnormalThreshold),
    timeoutMs: toNumber(pick("timeoutMs"), NUMERIC_SPECS.timeoutMs),
    maxConcurrency: toNumber(pick("maxConcurrency"), NUMERIC_SPECS.maxConcurrency),
    cacheHours: toNumber(pick("cacheHours"), NUMERIC_SPECS.cacheHours),
    debounceSeconds: toNumber(pick("debounceSeconds"), NUMERIC_SPECS.debounceSeconds),
    reviewerUid: toNumber(pick("reviewerUid"), NUMERIC_SPECS.reviewerUid),
    scoreCorrection: toBool(pick("scoreCorrection")),
    editEnabled: toBool(pick("editEnabled")),
    profileEnabled: toBool(pick("profileEnabled")),
    reviewRemote: toBool(pick("reviewRemote")),
    suspiciousEditAction: toAction(pick("suspiciousEditAction")),
    suspiciousProfileAction: toAction(pick("suspiciousProfileAction")),
    exemptGroups: toList(pick("exemptGroups")),
    newPostCids: validateCids(toList(pick("newPostCids"))),
    editCids: validateCids(toList(pick("editCids")))
  };

  if (next.suspiciousThreshold > next.abnormalThreshold) fail();
  if (next.reviewerUid && !(await user.isGlobalModerator(next.reviewerUid))) {
    throw new Error("[[ai-review:invalid-reviewer]]");
  }

  // Use meta.settings.set for cross-worker cache invalidation without ACP event logging.
  await meta.settings.set(
    "ai-review",
    {
      ...next,
      exemptGroups: JSON.stringify(next.exemptGroups),
      newPostCids: JSON.stringify(next.newPostCids),
      editCids: JSON.stringify(next.editCids)
    },
    true
  );
  return redact(next);
}
