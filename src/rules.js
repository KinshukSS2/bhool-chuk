import { matchGlob, matchesAny, substitute, compileGlob } from './glob.js';

/**
 * Rules link paths, not lines:
 *   { "when": "db/migrations/**", "then": "docs/schema.md" }
 *   { "when": "src/components/<name>/index.tsx", "then": "src/components/<name>/*.test.tsx" }
 *
 * For each changed file matching `when` (and not `unless`), every `then` glob, with captures
 * filled in, must match at least one changed file.
 */
export function evaluateRules(rules, changedFiles, allFiles) {
  const violations = [];
  const satisfied = [];
  for (const rule of rules) {
    const byExpected = new Map();
    for (const file of changedFiles) {
      if (rule.unless.length && matchesAny(rule.unless, file)) continue;
      let caps = null;
      for (const w of rule.when) {
        caps = matchGlob(w, file);
        if (caps) break;
      }
      if (!caps) continue;
      for (const t of rule.then) {
        const expected = substitute(t, caps);
        const re = compileGlob(expected).regex;
        const hit = changedFiles.find((c) => re.test(c));
        const key = expected;
        if (!byExpected.has(key)) {
          byExpected.set(key, { rule, expected, triggers: [], matchedBy: hit || null, exists: null });
        }
        byExpected.get(key).triggers.push(file);
      }
    }
    for (const v of byExpected.values()) {
      if (v.matchedBy) {
        satisfied.push(v);
        continue;
      }
      const re = compileGlob(v.expected).regex;
      v.exists = allFiles.some((f) => re.test(f));
      if (rule.ifExists && !v.exists) continue;
      v.triggers = [...new Set(v.triggers)];
      violations.push(v);
    }
  }
  return { violations, satisfied };
}

/** Does a rule say that changing `a` requires changing `b`? */
export function ruleCovers(rules, a, b) {
  for (const rule of rules) {
    if (rule.unless.length && matchesAny(rule.unless, a)) continue;
    for (const w of rule.when) {
      const caps = matchGlob(w, a);
      if (!caps) continue;
      if (rule.then.some((t) => compileGlob(substitute(t, caps)).regex.test(b))) return true;
    }
  }
  return false;
}

/** Rules that `file` participates in, from both directions. */
export function rulesForFile(rules, file, allFiles) {
  const triggers = [];
  const requiredBy = [];
  for (const rule of rules) {
    let caps = null;
    if (!(rule.unless.length && matchesAny(rule.unless, file))) {
      for (const w of rule.when) {
        caps = matchGlob(w, file);
        if (caps) break;
      }
    }
    if (caps) {
      const expected = rule.then.map((t) => substitute(t, caps));
      const existing = expected.map((e) => {
        const re = compileGlob(e).regex;
        return { pattern: e, files: allFiles.filter((f) => re.test(f) && f !== file).slice(0, 10) };
      });
      triggers.push({ rule, expected: existing });
    }
    if (rule.then.some((t) => !/<\w+>/.test(t) && compileGlob(t).regex.test(file))) requiredBy.push({ rule });
    else if (rule.then.some((t) => /<\w+>/.test(t))) {
      // Captured target: work backwards by checking every file that could trigger it.
      const sources = allFiles.filter((f) => {
        if (f === file) return false;
        for (const w of rule.when) {
          const c = matchGlob(w, f);
          if (c && rule.then.some((t) => compileGlob(substitute(t, c)).regex.test(file))) return true;
        }
        return false;
      });
      if (sources.length) requiredBy.push({ rule, sources: sources.slice(0, 10) });
    }
  }
  return { triggers, requiredBy };
}
