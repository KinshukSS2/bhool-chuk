import { grepMarkers, readFile } from './git.js';
import { matchesAny } from './glob.js';

/*
 * Marker syntax. It works in any language's comment style:
 *
 *   // lockstep:begin user-roles        # lockstep:begin user-roles
 *   ...                                 <!-- lockstep:begin user-roles -->
 *   // lockstep:end user-roles          -- lockstep:end
 *
 *   // lockstep:file api-schema         (the whole file belongs to the group)
 *
 * A marker must be alone on its line, optionally wrapped in a comment. This keeps
 * strings and prose that merely mention the syntax from being treated as markers.
 */

const OPEN = String.raw`(?:\/\/+!?|\/\*+!?|\{\/\*+|<!--+|\{-|\(\*|#+|\*|--|;+|%+|REM\b|::)?`;
const CLOSE = String.raw`(?:\*+\/\}?|--+>|-\}|\*\)|#+)?`;
const NAME = String.raw`[A-Za-z0-9][\w.\/@+-]*`;

export const MARKER_RE = new RegExp(String.raw`^\s*${OPEN}\s*lockstep:(begin|end|file)(?:[ \t]+(${NAME}))?[ \t]*${CLOSE}\s*$`, 'i');
const LOOSE_RE = new RegExp(String.raw`^\s*${OPEN}\s*lockstep:(begin|end|file)\b(.*)$`, 'i');

const MARKDOWN = /\.(md|mdx|markdown|mdown|mkd)$/i;

export function parseMarkerLine(text) {
  const m = MARKER_RE.exec(text);
  if (m) return { kind: m[1].toLowerCase(), name: m[2] || null };
  // Looks like a marker with a small mistake (e.g. a space in the name)? Report it.
  // Longer lines are prose that merely mention the syntax, so leave them alone.
  const loose = LOOSE_RE.exec(text);
  if (loose && !/lockstep:/i.test(loose[2]) && loose[2].trim().split(/\s+/).length <= 3) return { kind: 'malformed' };
  return null;
}

/** Lines inside fenced code blocks of a Markdown document (1-based line numbers). */
export function fencedLines(content) {
  const fenced = new Set();
  let fence = null;
  content.split(/\r?\n/).forEach((line, i) => {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      fenced.add(i + 1);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) fence = null;
    } else if (m) {
      fence = m[1];
      fenced.add(i + 1);
    }
  });
  return fenced;
}

/**
 * Turn marker lines of a single file into blocks.
 * lines: [{line, text}] sorted by line.
 */
export function parseFileMarkers(file, lines) {
  const blocks = [];
  const problems = [];
  const stack = [];
  const problem = (line, message, severity = 'error') => problems.push({ file, line, severity, message });

  for (const { line, text } of lines) {
    const mk = parseMarkerLine(text);
    if (!mk) continue;
    if (mk.kind === 'malformed') {
      problem(line, `Unreadable lockstep marker: "${text.trim()}". Expected e.g. "// lockstep:begin my-group" alone on the line (names: letters, digits, . _ - / @ +).`);
      continue;
    }
    if (mk.kind === 'file') {
      if (!mk.name) problem(line, '"lockstep:file" needs a group name.');
      else blocks.push({ group: mk.name, file, start: 1, end: Infinity, kind: 'file', markerLine: line });
      continue;
    }
    if (mk.kind === 'begin') {
      if (!mk.name) {
        problem(line, '"lockstep:begin" needs a group name, e.g. "lockstep:begin user-roles".');
        continue;
      }
      if (stack.some((s) => s.name === mk.name)) {
        problem(line, `Group "${mk.name}" is opened again before its previous block ended.`);
        continue;
      }
      stack.push({ name: mk.name, line });
      continue;
    }
    // end
    if (stack.length === 0) {
      problem(line, `"lockstep:end${mk.name ? ' ' + mk.name : ''}" has no matching "lockstep:begin".`);
      continue;
    }
    let idx = stack.length - 1;
    if (mk.name) {
      idx = stack.map((s) => s.name).lastIndexOf(mk.name);
      if (idx < 0) {
        problem(line, `"lockstep:end ${mk.name}" has no matching "lockstep:begin ${mk.name}" (open: ${stack.map((s) => s.name).join(', ')}).`);
        continue;
      }
    }
    const [open] = stack.splice(idx, 1);
    blocks.push({ group: open.name, file, start: open.line, end: line, kind: 'block' });
  }
  for (const open of stack) problem(open.line, `"lockstep:begin ${open.name}" is never closed with "lockstep:end ${open.name}".`);
  blocks.sort((a, b) => a.start - b.start);
  return { blocks, problems };
}

/**
 * Scan a snapshot for lockstep blocks.
 * Returns { blocks, problems, byGroup: Map<group, block[]> }.
 */
export function scanSnapshot(root, snapshot, { paths, ignore = [] } = {}) {
  const hits = grepMarkers(root, snapshot, paths);
  const blocks = [];
  const problems = [];
  for (const [file, rawLines] of hits) {
    if (ignore.length && matchesAny(ignore, file)) continue;
    let lines = rawLines;
    if (MARKDOWN.test(file)) {
      const content = readFile(root, snapshot, file);
      if (content != null) {
        const fenced = fencedLines(content);
        lines = lines.filter((l) => !fenced.has(l.line));
      }
    }
    lines.sort((a, b) => a.line - b.line);
    const res = parseFileMarkers(file, lines);
    blocks.push(...res.blocks);
    problems.push(...res.problems);
  }
  blocks.sort((a, b) => a.group.localeCompare(b.group) || a.file.localeCompare(b.file) || a.start - b.start);
  return { blocks, problems, byGroup: groupBlocks(blocks) };
}

export function groupBlocks(blocks) {
  const map = new Map();
  for (const b of blocks) {
    if (!map.has(b.group)) map.set(b.group, []);
    map.get(b.group).push(b);
  }
  return new Map([...map.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

export function blockLabel(b) {
  return b.kind === 'file' ? `${b.file}` : `${b.file}:${b.start}-${b.end}`;
}
