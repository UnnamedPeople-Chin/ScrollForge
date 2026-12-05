import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";

export const CAN_ANIMATE =
  typeof window !== "undefined" &&
  typeof Element !== "undefined" &&
  typeof Element.prototype.getAnimations === "function";

export function useAnimatedMount(
  open: boolean,
  exitMs = 150,
): { mounted: boolean; state: "open" | "closed" } {
  const [rendered, setRendered] = useState(open);

  useEffect(() => {
    if (open) {
      setRendered(true);
      return;
    }
    if (!CAN_ANIMATE) {
      setRendered(false);
      return;
    }
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const delay = reduced ? Math.min(exitMs, 120) : exitMs;
    const timer = window.setTimeout(() => setRendered(false), delay);
    return () => window.clearTimeout(timer);
  }, [open, exitMs]);

  if (!CAN_ANIMATE) {
    return { mounted: open, state: open ? "open" : "closed" };
  }
  return {
    mounted: open || rendered,
    state: open ? "open" : "closed",
  };
}

function measureOffsetRelativeTo(
  el: HTMLElement,
  ancestor: HTMLElement,
): { x: number; y: number; w: number; h: number } | null {
  let x = 0;
  let y = 0;
  let cur: HTMLElement | null = el;
  while (cur && cur !== ancestor) {
    x += cur.offsetLeft + (cur !== el ? cur.clientLeft : 0);
    y += cur.offsetTop + (cur !== el ? cur.clientTop : 0);
    cur = cur.offsetParent as HTMLElement | null;
  }
  if (cur !== ancestor) return null;
  return { x, y, w: el.offsetWidth, h: el.offsetHeight };
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

export function useSlidingIndicator(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: string | null,
  enabled = true,
): { ready: boolean; animated: boolean; style: CSSProperties | null } {
  const [rect, setRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [animated, setAnimated] = useState(false);
  const hasMeasuredRef = useRef(false);

  useLayoutEffect(() => {
    if (!enabled || !activeKey || !containerRef.current) {
      hasMeasuredRef.current = false;
      setRect(null);
      setAnimated(false);
      return;
    }

    const container = containerRef.current;
    const update = () => {
      const selector = `[data-pill-key="${escapeAttrValue(activeKey)}"]`;
      const target = container.querySelector<HTMLElement>(selector);
      if (!target) {
        setRect(null);
        return;
      }
      const next = measureOffsetRelativeTo(target, container);
      if (!next || next.w <= 0 || next.h <= 0) {
        setRect(null);
        return;
      }
      setRect((prev) =>
        prev && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h
          ? prev
          : next,
      );
      if (!hasMeasuredRef.current) {
        hasMeasuredRef.current = true;
        requestAnimationFrame(() => setAnimated(true));
      }
    };

    update();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(update);
      ro.observe(container);
    }
    window.addEventListener("resize", update);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [activeKey, containerRef, enabled]);

  const ready = Boolean(enabled && rect && rect.w > 0);
  const style: CSSProperties | null = ready && rect
    ? {
        transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`,
        width: rect.w,
        height: rect.h,
      }
    : null;

  return { ready, animated, style };
}

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(", ");

export function useModalFocusTrap(
  open: boolean,
  dialogRef: RefObject<HTMLElement | null>,
): void {
  const prevFocusedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    prevFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const rafId = window.requestAnimationFrame(() => {
      const root = dialogRef.current;
      if (!root) return;
      if (root.contains(document.activeElement)) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      const first = focusables[0] ?? root;
      first.focus({ preventScroll: true });
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusables.length === 0) {
        e.preventDefault();
        root.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!root.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey) {
        if (active === first || active === root) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener("keydown", onKeyDown, true);
      const prev = prevFocusedRef.current;
      prevFocusedRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [dialogRef, open]);
}
