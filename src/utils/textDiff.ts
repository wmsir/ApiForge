export type DiffLineType = "added" | "removed" | "unchanged";

export interface DiffLine {
  type: DiffLineType;
  text: string;
  oldLineNum?: number;
  newLineNum?: number;
}

export interface DiffResult {
  lines: DiffLine[];
  added: number;
  removed: number;
  unchanged: number;
  identical: boolean;
}

const MAX_LCS_CELLS = 1_600_000;

function splitLines(input: string): string[] {
  if (input.length === 0) return [];
  return input.replace(/\r\n/g, "\n").split("\n");
}

function fallbackLinearDiff(
  oldMid: string[],
  newMid: string[],
  oldOffset: number,
  newOffset: number
): DiffLine[] {
  const out: DiffLine[] = [];
  for (let i = 0; i < oldMid.length; i++) {
    out.push({ type: "removed", text: oldMid[i] ?? "", oldLineNum: oldOffset + i + 1 });
  }
  for (let j = 0; j < newMid.length; j++) {
    out.push({ type: "added", text: newMid[j] ?? "", newLineNum: newOffset + j + 1 });
  }
  return out;
}

/**
 * Computes a line-level LCS diff between `baseline` and `current`,
 * trimming common prefix/suffix lines first for speed and memory safety.
 */
export function computeLineDiff(baseline: string, current: string): DiffResult {
  const a = splitLines(baseline);
  const b = splitLines(current);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const lines: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    lines.push({ type: "unchanged", text: a[i] ?? "", oldLineNum: i + 1, newLineNum: i + 1 });
  }

  const oldMid = a.slice(prefix, a.length - suffix);
  const newMid = b.slice(prefix, b.length - suffix);
  const m = oldMid.length;
  const n = newMid.length;

  if (m > 0 || n > 0) {
    if (m * n > MAX_LCS_CELLS) {
      lines.push(...fallbackLinearDiff(oldMid, newMid, prefix, prefix));
    } else {
      const cols = n + 1;
      const dp = new Uint32Array((m + 1) * cols);
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          if (oldMid[i] === newMid[j]) {
            dp[i * cols + j] = (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1;
          } else {
            const down = dp[(i + 1) * cols + j] ?? 0;
            const right = dp[i * cols + (j + 1)] ?? 0;
            dp[i * cols + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (oldMid[i] === newMid[j]) {
          lines.push({
            type: "unchanged",
            text: oldMid[i] ?? "",
            oldLineNum: prefix + i + 1,
            newLineNum: prefix + j + 1,
          });
          i++;
          j++;
        } else {
          const down = dp[(i + 1) * cols + j] ?? 0;
          const right = dp[i * cols + (j + 1)] ?? 0;
          if (down >= right) {
            lines.push({ type: "removed", text: oldMid[i] ?? "", oldLineNum: prefix + i + 1 });
            i++;
          } else {
            lines.push({ type: "added", text: newMid[j] ?? "", newLineNum: prefix + j + 1 });
            j++;
          }
        }
      }
      while (i < m) {
        lines.push({ type: "removed", text: oldMid[i] ?? "", oldLineNum: prefix + i + 1 });
        i++;
      }
      while (j < n) {
        lines.push({ type: "added", text: newMid[j] ?? "", newLineNum: prefix + j + 1 });
        j++;
      }
    }
  }

  const oldTailStart = a.length - suffix;
  const newTailStart = b.length - suffix;
  for (let k = 0; k < suffix; k++) {
    lines.push({
      type: "unchanged",
      text: a[oldTailStart + k] ?? "",
      oldLineNum: oldTailStart + k + 1,
      newLineNum: newTailStart + k + 1,
    });
  }

  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const l of lines) {
    if (l.type === "added") added++;
    else if (l.type === "removed") removed++;
    else unchanged++;
  }

  return {
    lines,
    added,
    removed,
    unchanged,
    identical: added === 0 && removed === 0,
  };
}
