export interface BatchQueue<T> {
  push: (item: T) => void;
  clear: () => void;
  flushNow: () => void;
  dispose: () => void;
}

/**
 * Prepends chronologically ordered items (`incomingOldestFirst`) to a newest-first
 * bounded list (`prev`) in a single allocation without exceeding `limit`.
 */
export function prependBounded<T>(prev: T[], incomingOldestFirst: T[], limit: number): T[] {
  if (limit <= 0) return [];
  if (incomingOldestFirst.length === 0) return prev;
  if (incomingOldestFirst.length >= limit) {
    return incomingOldestFirst.slice(-limit).reverse();
  }
  const reversed = [...incomingOldestFirst].reverse();
  const keep = limit - reversed.length;
  return keep >= prev.length ? [...reversed, ...prev] : [...reversed, ...prev.slice(0, keep)];
}

/**
 * Coalesces high-frequency incoming events into at most one flush per animation frame
 * (falling back to a 16ms timer outside browser environments) to prevent React render storms.
 */
export function createBatchQueue<T>(onFlush: (batch: T[]) => void): BatchQueue<T> {
  let pending: T[] = [];
  let handle: number | null = null;
  let usesRaf = false;
  let disposed = false;

  const cancelScheduled = () => {
    if (handle === null) return;
    if (usesRaf && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(handle);
    } else {
      clearTimeout(handle);
    }
    handle = null;
  };

  const flushNow = () => {
    cancelScheduled();
    if (disposed || pending.length === 0) return;
    const batch = pending;
    pending = [];
    onFlush(batch);
  };

  const push = (item: T) => {
    if (disposed) return;
    pending.push(item);
    if (handle === null) {
      if (typeof requestAnimationFrame === "function") {
        usesRaf = true;
        handle = requestAnimationFrame(() => {
          handle = null;
          flushNow();
        });
      } else {
        usesRaf = false;
        handle = Number(
          setTimeout(() => {
            handle = null;
            flushNow();
          }, 16)
        );
      }
    }
  };

  const clear = () => {
    cancelScheduled();
    pending = [];
  };

  const dispose = () => {
    disposed = true;
    clear();
  };

  return { push, clear, flushNow, dispose };
}
