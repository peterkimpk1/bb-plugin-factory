// Pull requests as real links. Every pull request the plugin shows is an
// anchor with its URL that opens a new tab, so a right click, a middle click
// and a modified click do what a browser does with a link. A plain click keeps
// doing what that place did before (open it the BB way, or open the run).
// Only an https URL on github.com becomes a link; anything else from the
// index shows as plain text. No JSX here, so node:test renders it directly.
import { createElement, type MouseEvent, type ReactNode } from "react";

/** The URL as a link target, or null when it is not an https URL on github.com. */
export function pullRequestHref(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || parsed.port !== "" || parsed.username !== "" || parsed.password !== "") return null;
  return parsed.href;
}

/** A left click with no modifier key: the click the page handles itself. Anything else is the browser's. */
export function isPlainClick(event: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** BB's desktop app has no native link menu, so the plugin draws its own there. */
export function isDesktopApp(userAgent: string): boolean {
  return /\bElectron\//.test(userAgent);
}

export type PrAnchorProps = {
  url: string;
  className?: string;
  title?: string;
  children: ReactNode;
  /** What a plain click does here. */
  onPlainClick: () => void;
  /** A right click in the desktop app; the browser's own menu shows everywhere else. */
  onDesktopMenu?: (href: string) => void;
};

export function PrAnchor({ url, className, title, children, onPlainClick, onDesktopMenu }: PrAnchorProps) {
  const href = pullRequestHref(url);
  if (href === null) return createElement("span", { className, title }, children);
  return createElement(
    "a",
    {
      href,
      target: "_blank",
      rel: "noopener noreferrer",
      className,
      title,
      "data-pr-link": "",
      onClick: (event: MouseEvent<HTMLAnchorElement>) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onPlainClick();
      },
      onContextMenu: (event: MouseEvent<HTMLAnchorElement>) => {
        if (onDesktopMenu === undefined || !isDesktopApp(navigator.userAgent)) return;
        event.preventDefault();
        onDesktopMenu(href);
      },
    },
    children,
  );
}

/**
 * A BB Tasks task as an in-app link: the Tasks panel's route for that task,
 * `/plugins/tasks/tasks/task/<key>`. Null for anything that is not a task key.
 */
export function taskHref(key: string): string | null {
  return /^[A-Z][A-Z0-9]{0,9}-\d+$/.test(key) ? `/plugins/tasks/tasks/task/${key}` : null;
}
