import { useLayoutEffect, type RefObject } from "react";

// The browser top layer escapes scroll clipping without moving the picker out
// of its form, so existing focus, outside-click and theme rules still apply.
export function usePickerPopover(
  open: boolean,
  anchor: RefObject<HTMLElement>,
  panel: RefObject<HTMLElement>,
  align: "start" | "end" = "start",
) {
  useLayoutEffect(() => {
    const root = anchor.current;
    const element = panel.current as (HTMLElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!open || !root || !element) return;
    if (element.showPopover) {
      element.setAttribute("popover", "manual");
      element.showPopover();
    }
    const position = () => {
      const rect = root.getBoundingClientRect();
      const gap = 6;
      const edge = 10;
      const bottom = window.innerHeight - edge;
      const below = bottom - rect.bottom - gap;
      const above = rect.top - gap - edge;
      const footer = root.closest(".task-dialog")?.querySelector(":scope > footer");
      const lowerEdge = footer?.getBoundingClientRect().top ?? bottom;
      const up = lowerEdge - rect.bottom - gap < element.scrollHeight && (above >= element.scrollHeight || above > below);
      const left = align === "end" ? rect.right - element.offsetWidth : rect.left;
      element.style.maxHeight = `${bottom - edge}px`;
      element.style.left = `${Math.max(edge, Math.min(left, window.innerWidth - element.offsetWidth - edge))}px`;
      const top = up ? rect.top - element.offsetHeight - gap : rect.bottom + gap;
      element.style.top = `${Math.max(edge, Math.min(top, bottom - element.offsetHeight))}px`;
    };
    position();
    const onScroll = (event: Event) => {
      if (!element.contains(event.target as Node)) position();
    };
    window.addEventListener("resize", position);
    document.addEventListener("scroll", onScroll, true);
    const observer = new ResizeObserver(position);
    observer.observe(root);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", onScroll, true);
      element.hidePopover?.();
    };
  }, [open, anchor, panel, align]);
}
