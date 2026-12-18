import { describe, expect, it, vi } from "vitest";
import { createBatchQueue, prependBounded } from "../utils/batchQueue";

describe("RAF batch queue and bounded newest-first prepend", () => {
  it("prepends chronologically batched items newest-first while enforcing limit", () => {
    expect(prependBounded([10, 9], [11, 12, 13], 4)).toEqual([13, 12, 11, 10]);
    expect(prependBounded([1, 2], [3, 4, 5, 6], 3)).toEqual([6, 5, 4]);
    expect(prependBounded([1, 2], [], 5)).toEqual([1, 2]);
  });

  it("coalesces burst events into a single flush and cleans up on clear/dispose", () => {
    vi.useFakeTimers();
    const flushes: number[][] = [];
    const queue = createBatchQueue<number>((batch) => flushes.push(batch));

    queue.push(1);
    queue.push(2);
    queue.push(3);
    expect(flushes).toHaveLength(0);

    vi.advanceTimersByTime(20);
    expect(flushes).toEqual([[1, 2, 3]]);

    // clear cancels queued items before flush
    queue.push(4);
    queue.push(5);
    queue.clear();
    vi.advanceTimersByTime(20);
    expect(flushes).toEqual([[1, 2, 3]]);

    // dispose cancels queued items and ignores subsequent pushes
    queue.push(6);
    queue.dispose();
    queue.push(7);
    vi.advanceTimersByTime(20);
    expect(flushes).toEqual([[1, 2, 3]]);
    vi.useRealTimers();
  });
});
