export type DiffRowType = "hunk" | "add" | "del" | "context";

export interface DiffRow {
  type: DiffRowType;
  oldNo: number | null;
  newNo: number | null;
  text: string;
}

export interface ParsedDiff {
  rows: DiffRow[];
  add: number;
  del: number;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/** Turn git's unified diff into rows with old/new line numbers. File headers are dropped. */
export function parseUnifiedDiff(diff: string): ParsedDiff {
  const rows: DiffRow[] = [];
  let add = 0;
  let del = 0;
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;

  for (const line of diff.split("\n")) {
    const hunk = HUNK_RE.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      rows.push({ type: "hunk", oldNo: null, newNo: null, text: hunk[3].trim() });
      continue;
    }
    if (!inHunk) continue;
    const first = line[0];
    if (first === "+") {
      if (line.startsWith("+++")) continue;
      rows.push({ type: "add", oldNo: null, newNo, text: line.slice(1) });
      newNo += 1;
      add += 1;
    } else if (first === "-") {
      if (line.startsWith("---")) continue;
      rows.push({ type: "del", oldNo, newNo: null, text: line.slice(1) });
      oldNo += 1;
      del += 1;
    } else if (first === " ") {
      rows.push({ type: "context", oldNo, newNo, text: line.slice(1) });
      oldNo += 1;
      newNo += 1;
    }
  }
  return { rows, add, del };
}
