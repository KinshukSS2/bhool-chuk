/**
 * Parse `git diff -U0 --no-renames` output into per-file hunk lists.
 * Returns Map<path, { path, status: 'A'|'D'|'M', binary, hunks: [{oldStart, oldCount, newStart, newCount}] }>
 */
export function parseDiff(text) {
  const files = new Map();
  let cur = null;
  const lines = text.split('\n');
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      cur = { path: pathFromHeader(line.slice(11)), status: 'M', binary: false, hunks: [], inHeader: true };
      if (cur.path != null) files.set(cur.path, cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('@@')) {
      cur.inHeader = false;
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (m) {
        cur.hunks.push({
          oldStart: Number(m[1]),
          oldCount: m[2] === undefined ? 1 : Number(m[2]),
          newStart: Number(m[3]),
          newCount: m[4] === undefined ? 1 : Number(m[4]),
        });
      }
      continue;
    }
    if (!cur.inHeader) continue;
    if (line.startsWith('new file mode')) cur.status = 'A';
    else if (line.startsWith('deleted file mode')) cur.status = 'D';
    else if (line.startsWith('Binary files ')) cur.binary = true;
    else if (line.startsWith('+++ ') || line.startsWith('--- ')) {
      const p = line.slice(4);
      if (p !== '/dev/null') {
        const clean = stripPrefix(unquote(p));
        if (clean && clean !== cur.path) {
          files.delete(cur.path);
          cur.path = clean;
          files.set(clean, cur);
        }
      }
    }
  }
  for (const f of files.values()) delete f.inHeader;
  return files;
}

function pathFromHeader(rest) {
  if (rest.startsWith('"')) {
    const m = /^("(?:[^"\\]|\\.)*")/.exec(rest);
    return m ? stripPrefix(unquote(m[1])) : null;
  }
  // "a/<p> b/<p>": without renames both sides are the same path.
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest[half] === ' ') return stripPrefix(rest.slice(0, half));
  const idx = rest.indexOf(' b/');
  return stripPrefix(idx > 0 ? rest.slice(0, idx) : rest);
}

function stripPrefix(p) {
  return p.replace(/^[ab]\//, '');
}

export function unquote(s) {
  if (!s.startsWith('"') || !s.endsWith('"')) return s;
  const body = s.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const n = body[++i];
    const map = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
    if (n in map) bytes.push(map[n]);
    else if (/[0-7]/.test(n)) {
      bytes.push(parseInt(body.slice(i, i + 3), 8));
      i += 2;
    } else bytes.push(...Buffer.from(n, 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Did the change add or delete anything within new-side lines [start, end]? */
export function touchesNew(change, start, end) {
  if (!change) return false;
  if (change.binary || change.status !== 'M') return true;
  for (const h of change.hunks) {
    if (h.newCount > 0) {
      const hEnd = h.newStart + h.newCount - 1;
      if (h.newStart <= end && hEnd >= start) return true;
    } else if (h.newStart >= start && h.newStart < end) {
      // pure deletion between new lines newStart and newStart+1
      return true;
    }
  }
  return false;
}

/** Is new-side line `line` an added line? */
export function isAddedLine(change, line) {
  if (!change) return false;
  if (change.status === 'A') return true;
  return change.hunks.some((h) => h.newCount > 0 && line >= h.newStart && line < h.newStart + h.newCount);
}

/** Total lines added / removed, for display. */
export function changeSize(change) {
  let add = 0;
  let del = 0;
  for (const h of change.hunks) {
    add += h.newCount;
    del += h.oldCount;
  }
  return { add, del };
}
