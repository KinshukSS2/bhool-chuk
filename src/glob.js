/**
 * Small, dependency-free glob matcher with named captures.
 *
 *   **        any number of path segments
 *   *         anything except "/"
 *   ?         one character except "/"
 *   {a,b}     alternatives
 *   [abc]     character class
 *   <name>    one path-segment-ish capture (no "/"), reusable in a rule's `then`
 *
 * A pattern without "/" matches the basename at any depth (like .gitignore).
 * A leading "/" anchors to the repository root. A trailing "/" matches a directory's contents.
 */

const cache = new Map();

export function compileGlob(pattern) {
  if (cache.has(pattern)) return cache.get(pattern);
  let p = String(pattern).trim();
  let anchored = false;
  if (p.startsWith('/')) {
    anchored = true;
    p = p.slice(1);
  } else if (p.startsWith('./')) {
    anchored = true;
    p = p.slice(2);
  }
  if (p.endsWith('/')) p += '**';
  const basenameOnly = !anchored && !p.includes('/');
  const captures = [];
  const body = translate(p, captures);
  const source = basenameOnly ? `^(?:.*/)?${body}$` : `^${body}$`;
  const compiled = { pattern, regex: new RegExp(source), captures };
  cache.set(pattern, compiled);
  return compiled;
}

function translate(p, captures) {
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') {
        const atSegStart = i === 0 || p[i - 1] === '/';
        if (p[i + 2] === '/' && atSegStart) {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '{') {
      const close = p.indexOf('}', i);
      if (close < 0) {
        re += '\\{';
        continue;
      }
      const alts = p.slice(i + 1, close).split(',');
      re += `(?:${alts.map((a) => translate(a, captures)).join('|')})`;
      i = close;
    } else if (ch === '[') {
      const close = p.indexOf(']', i + 1);
      if (close < 0) {
        re += '\\[';
        continue;
      }
      let cls = p.slice(i + 1, close);
      if (cls.startsWith('!')) cls = '^' + cls.slice(1);
      re += `[${cls.replace(/\\/g, '\\\\')}]`;
      i = close;
    } else if (ch === '<') {
      const close = p.indexOf('>', i);
      const name = close > 0 ? p.slice(i + 1, close) : '';
      if (/^[A-Za-z_][\w]*$/.test(name)) {
        captures.push(name);
        re += '([^/]+?)';
        i = close;
      } else {
        re += '<';
      }
    } else {
      re += ch.replace(/[.+^$()|\\]/g, '\\$&');
    }
  }
  return re;
}

/** Match a path; returns null or an object of named captures. */
export function matchGlob(pattern, file) {
  const g = compileGlob(pattern);
  const m = g.regex.exec(file);
  if (!m) return null;
  const caps = {};
  g.captures.forEach((name, idx) => {
    if (!(name in caps)) caps[name] = m[idx + 1];
  });
  return caps;
}

export function matchesAny(patterns, file) {
  for (const p of patterns) if (matchGlob(p, file)) return true;
  return false;
}

/** Replace <name> placeholders with captured values. */
export function substitute(pattern, caps) {
  return pattern.replace(/<([A-Za-z_]\w*)>/g, (all, name) => (name in caps ? caps[name] : all));
}
