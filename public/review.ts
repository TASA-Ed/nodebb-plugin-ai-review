import { translate } from "translator";
import { confirmDialog, emitSocket, formatTimeElements } from "./ui.js";

function confirmKey(type: string, action: string): string {
  if (type === "aboutme" || type === "signature") {
    return `[[ai-review:confirm-${action === "clear" ? "clear" : "rollback"}-${type}]]`;
  }
  return `[[ai-review:confirm-${action}]]`;
}

export function init(): void {
  const root = document.getElementById("ai-review-page");
  if (!root) return;
  formatTimeElements(root);

  const status = root.querySelector<HTMLElement>("[data-list-status]")!;
  const errorBox = root.querySelector<HTMLElement>("[data-list-error]")!;
  const stale = root.querySelector<HTMLElement>("[data-stale]")!;
  const reload = stale.querySelector<HTMLButtonElement>("button")!;
  let busy = false;

  root.addEventListener("click", async (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("[data-refresh]")) {
      if (!busy) ajaxify.refresh();
      return;
    }
    const button = event.target.closest<HTMLButtonElement>("[data-action]");
    if (!button || button.disabled || busy) return;

    const card = button.closest<HTMLElement>("[data-target-id]")!;
    const itemType = card.dataset.type || "edit";
    const targetId = card.dataset.targetId || card.dataset.pid!;
    const action = button.dataset.action!;

    busy = true;
    try {
      if (action !== "approve" && !(await confirmDialog(confirmKey(itemType, action)))) return;
      root.setAttribute("aria-busy", "true");
      for (const control of root.querySelectorAll<HTMLButtonElement>(
        "[data-action], [data-refresh]"
      )) {
        control.dataset.wasDisabled = control.disabled ? "1" : "0";
        control.disabled = true;
      }
      errorBox.hidden = true;
      stale.hidden = true;
      status.textContent = await translate("[[ai-review:processing]]");

      const result = await emitSocket<{ success: boolean }>(
        "plugins.aiReview.act",
        {
          type: itemType,
          targetId,
          pid: itemType === "edit" ? targetId : undefined,
          action,
          revision: card.dataset.revision
        },
        "[[ai-review:action-error]]"
      );
      if (!result.success) throw new Error("[[ai-review:action-error]]");
      status.textContent = await translate("[[ai-review:action-saved]]");
      ajaxify.refresh();
    } catch (error: unknown) {
      status.textContent = "";
      const message = error instanceof Error ? error.message : "";
      if (message === "[[ai-review:stale-revision]]") {
        stale.hidden = false;
        reload.focus();
        card.dataset.stale = "1";
      } else {
        const known = [
          "[[ai-review:not-allowed]]",
          "[[ai-review:not-found]]",
          "[[ai-review:history-required]]",
          "[[ai-review:reviewer-unavailable]]"
        ];
        errorBox.textContent = await translate(
          known.includes(message) ? message : "[[ai-review:action-error]]"
        );
        errorBox.hidden = false;
        errorBox.focus();
      }
    } finally {
      busy = false;
      root.removeAttribute("aria-busy");
      for (const control of root.querySelectorAll<HTMLButtonElement>("[data-was-disabled]")) {
        control.disabled =
          control.dataset.wasDisabled === "1" || Boolean(control.closest('[data-stale="1"]'));
        delete control.dataset.wasDisabled;
      }
      if (!stale.hidden) reload.focus();
    }
  });
}
