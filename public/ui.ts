import { confirm } from "modals";

const formatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23"
});

export function formatLocalTime(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : formatter.format(date);
}

export function formatTimeElements(root: ParentNode): void {
  for (const el of root.querySelectorAll<HTMLTimeElement>("time[datetime]")) {
    const raw = el.getAttribute("datetime");
    if (!raw) continue;
    const formatted = formatLocalTime(raw);
    if (!formatted) continue;
    el.textContent = formatted;
    el.title = raw;
  }
}

export function confirmDialog(message: string): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  confirm(message, resolve);
  return promise;
}

export function emitSocket<T>(
  event: string,
  payload: Record<string, unknown>,
  fallbackError: string
): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  (
    socket.emit as (
      event: string,
      data: Record<string, unknown>,
      cb: (error: { message: string } | null, result?: T) => void
    ) => void
  )(event, payload, (error, result) => {
    if (error) reject(new Error(error.message));
    else if (result) resolve(result);
    else reject(new Error(fallbackError));
  });
  return promise;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v);
    }
  }
  for (const child of children) {
    if (child) node.append(child);
  }
  return node;
}
