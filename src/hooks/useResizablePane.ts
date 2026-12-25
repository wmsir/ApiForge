import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

interface UseResizablePaneOptions {
  storageKey: string;
  defaultValue: number;
  min: number;
  max: number;
}

export function useResizablePane({
  storageKey,
  defaultValue,
  min,
  max,
}: UseResizablePaneOptions) {
  const [value, setValue] = useState<number>(() => {
    if (typeof localStorage === "undefined") return defaultValue;
    const raw = Number(localStorage.getItem(storageKey));
    if (Number.isFinite(raw) && raw >= min && raw <= max) return raw;
    return defaultValue;
  });
  const [dragging, setDragging] = useState(false);
  const valueRef = useRef(value);
  valueRef.current = value;

  const commit = useCallback(
    (next: number) => {
      const clamped = Math.max(min, Math.min(max, next));
      setValue(clamped);
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(storageKey, String(Math.round(clamped * 10) / 10));
      }
    },
    [min, max, storageKey]
  );

  const reset = useCallback(() => commit(defaultValue), [commit, defaultValue]);

  const startPixelDrag = useCallback(
    (e: ReactPointerEvent<HTMLElement>, direction: 1 | -1 = 1) => {
      e.preventDefault();
      const startX = e.clientX;
      const startVal = valueRef.current;
      setDragging(true);
      const onMove = (ev: PointerEvent) => {
        commit(startVal + (ev.clientX - startX) * direction);
      };
      const onUp = () => {
        setDragging(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [commit]
  );

  const startRatioDrag = useCallback(
    (
      e: ReactPointerEvent<HTMLElement>,
      containerEl: HTMLElement | null,
      axis: "horizontal" | "vertical"
    ) => {
      if (!containerEl) return;
      e.preventDefault();
      const rect = containerEl.getBoundingClientRect();
      setDragging(true);
      const onMove = (ev: PointerEvent) => {
        const pct =
          axis === "horizontal"
            ? ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100
            : ((ev.clientY - rect.top) / Math.max(1, rect.height)) * 100;
        commit(pct);
      };
      const onUp = () => {
        setDragging(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [commit]
  );

  return { value, dragging, reset, startPixelDrag, startRatioDrag };
}
