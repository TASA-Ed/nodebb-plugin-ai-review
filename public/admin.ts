import { off as offHook, on as onHook } from "hooks";
import { translate } from "translator";
import { confirmDialog, el, emitSocket, formatLocalTime, formatTimeElements } from "./ui.js";

const SWITCHES = [
  "scoreCorrection",
  "editEnabled",
  "profileEnabled",
  "reviewRemote",
  "clearApiKey"
] as const;
const AUDIT_MAX_ROWS = 30;
const VERDICT_TONES: Record<string, string> = {
  NORMAL: "text-bg-success",
  SUSPICIOUS: "text-bg-warning",
  ABNORMAL: "text-bg-danger",
  ERROR: "text-bg-danger"
};

let cleanupAuditFollow: (() => void) | null = null;

function buildAuditRow(entry: AuditSocketPayload): HTMLTableRowElement {
  const date = new Date(Number(entry.ts));
  const iso = Number.isNaN(date.getTime()) ? "" : date.toISOString();
  const relativePath =
    typeof config !== "undefined" && config.relative_path ? config.relative_path : "";

  const targetNode = entry.pid
    ? el("a", {
        href: `${relativePath}/post/${encodeURIComponent(String(entry.pid))}`,
        text: `#${entry.pid}`
      })
    : (entry.kind === "aboutme" || entry.kind === "signature") && entry.uid
      ? el("a", {
          href: `${relativePath}/uid/${encodeURIComponent(String(entry.uid))}`,
          text: `UID ${entry.uid}`
        })
      : entry.queueId
        ? el("span", { class: "text-muted", text: String(entry.queueId) })
        : null;

  const reasonsNode =
    Array.isArray(entry.reasons) && entry.reasons.length > 0
      ? el(
          "ul",
          { class: "ai-review-reasons mb-0" },
          ...entry.reasons.map((reason) => el("li", { text: String(reason) }))
        )
      : null;

  return el(
    "tr",
    entry.id ? { "data-audit-id": entry.id } : undefined,
    el(
      "td",
      { class: "ai-col-date text-nowrap text-muted small" },
      el(
        "time",
        iso ? { datetime: iso, title: iso, text: formatLocalTime(date) || iso } : undefined
      )
    ),
    el(
      "td",
      { class: "ai-col-post text-nowrap" },
      targetNode,
      entry.kind &&
        el("span", { class: "badge text-bg-light border ms-1", text: String(entry.kind) })
    ),
    el(
      "td",
      { class: "ai-col-verdict text-nowrap" },
      el("span", {
        class: `badge ${VERDICT_TONES[entry.verdict ?? ""] ?? "text-bg-secondary"}`,
        text: entry.verdict ?? ""
      })
    ),
    el("td", {
      class: "ai-col-score text-end text-tabular text-nowrap",
      text: entry.score !== undefined ? String(entry.score) : ""
    }),
    el("td", { class: "ai-col-reasons" }, reasonsNode),
    el("td", { class: "ai-col-model small text-muted", text: entry.model ?? "" }),
    el("td", { class: "ai-col-action text-nowrap small", text: entry.action ?? "" }),
    el("td", {
      class: "ai-col-actor text-end text-tabular text-nowrap small",
      text: entry.actorUid !== undefined ? String(entry.actorUid) : ""
    })
  );
}

function initAuditLog(root: ParentNode): void {
  cleanupAuditFollow?.();
  cleanupAuditFollow = null;

  const section = root.querySelector<HTMLElement>("[data-audit-section]");
  if (!section) return;
  formatTimeElements(section);

  const toggle = section.querySelector<HTMLInputElement>("[data-audit-follow]");
  const emptyState = section.querySelector<HTMLElement>("[data-audit-empty]");
  const tableWrap = section.querySelector<HTMLElement>("[data-audit-table-wrap]");
  const tbody = section.querySelector<HTMLTableSectionElement>("[data-audit-body]");
  if (!toggle || !tbody) return;

  let active = false;

  const onAuditEvent = (entry: AuditSocketPayload): void => {
    if (!active || !section.isConnected) return;
    if (entry.id && tbody.querySelector(`tr[data-audit-id="${CSS.escape(entry.id)}"]`)) return;
    if (emptyState) emptyState.hidden = true;
    if (tableWrap) tableWrap.hidden = false;
    tbody.prepend(buildAuditRow(entry));
    while (tbody.rows.length > AUDIT_MAX_ROWS) tbody.deleteRow(tbody.rows.length - 1);
  };

  const onReconnect = (): void => {
    if (active && section.isConnected) {
      socket.emit("admin.plugins.aiReviewFollowAudit", { follow: true });
    }
  };

  const cleanup = (): void => {
    socket.off("event:ai-review.audit", onAuditEvent);
    socket.off("reconnected", onReconnect);
    offHook("action:ajaxify.start", cleanup);
    if (active) {
      active = false;
      socket.emit("admin.plugins.aiReviewFollowAudit", { follow: false });
    }
    cleanupAuditFollow = null;
  };

  socket.on("event:ai-review.audit", onAuditEvent);
  socket.on("reconnected", onReconnect);
  onHook("action:ajaxify.start", cleanup);
  cleanupAuditFollow = cleanup;

  toggle.addEventListener("change", () => {
    toggle.disabled = true;
    socket.emit(
      "admin.plugins.aiReviewFollowAudit",
      { follow: toggle.checked },
      (error, result) => {
        toggle.disabled = false;
        if (error || !result) {
          toggle.checked = active;
          return;
        }
        active = Boolean(result.following);
        toggle.checked = active;
      }
    );
  });
}

export function init(): void {
  const root = document.querySelector(".ai-review-admin") ?? document;
  initAuditLog(root);
  const form = document.querySelector<HTMLFormElement>("#ai-review-settings");
  if (!form) return;

  const submits = Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '#ai-review-settings [type="submit"], button[type="submit"][form="ai-review-settings"]'
    )
  );
  const status = form.querySelector<HTMLElement>("[data-save-status]")!;
  const errorBox = form.querySelector<HTMLElement>("[data-save-error]")!;
  const field = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  const setSubmitting = (disabled: boolean) => {
    for (const button of submits) button.disabled = disabled;
  };

  let saving = false;
  setSubmitting(false);

  form.addEventListener("submit", async (event: SubmitEvent) => {
    event.preventDefault();
    if (saving || !form.reportValidity()) return;
    const input: Record<string, FormDataEntryValue | boolean> = Object.fromEntries(
      new FormData(form)
    );
    for (const key of SWITCHES) input[key] = field(key).checked;
    saving = true;
    try {
      if (input.clearApiKey && !(await confirmDialog("[[ai-review:confirm-clear-key]]"))) return;
      setSubmitting(true);
      form.setAttribute("aria-busy", "true");
      errorBox.hidden = true;
      status.textContent = await translate("[[ai-review:saving]]");
      const result = await emitSocket<{ settings: { apiKeyConfigured: boolean } }>(
        "admin.plugins.saveAiReview",
        input,
        "[[ai-review:save-error]]"
      );
      field("apiKey").value = "";
      field("clearApiKey").checked = false;
      form.querySelector<HTMLElement>("[data-api-key-status]")!.textContent = await translate(
        result.settings.apiKeyConfigured
          ? "[[ai-review:key-configured]]"
          : "[[ai-review:key-empty]]"
      );
      status.textContent = await translate("[[ai-review:saved]]");
    } catch (error: unknown) {
      status.textContent = "";
      const known = [
        "[[ai-review:invalid-settings]]",
        "[[ai-review:invalid-reviewer]]",
        "[[ai-review:not-allowed]]"
      ];
      const msg = error instanceof Error ? error.message : "";
      errorBox.textContent = await translate(
        known.includes(msg) ? msg : "[[ai-review:save-error]]"
      );
      errorBox.hidden = false;
      errorBox.focus();
    } finally {
      saving = false;
      setSubmitting(false);
      form.removeAttribute("aria-busy");
    }
  });
}
