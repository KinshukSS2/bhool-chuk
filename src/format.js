import { appendFileSync } from 'node:fs';
import { blockLabel } from './markers.js';

const useColor = () => {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
  return Boolean(process.stdout.isTTY);
};

const wrap = (open, close) => (s) => (useColor() ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));
export const c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  gray: wrap(90, 39),
};

export const sym = {
  ok: () => c.green('✔'),
  bad: () => c.red('✖'),
  warn: () => c.yellow('▲'),
  skip: () => c.gray('↷'),
  hint: () => c.cyan('◆'),
  arrow: () => c.gray('→'),
};

const pct = (x) => `${Math.round(x * 100)}%`;
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - s.length));

// ─── check ────────────────────────────────────────────────────────────────────

export function renderCheckPretty(report, { verbose = false } = {}) {
  const L = [];
  const header = `${c.bold('lockstep')} ${c.gray('·')} ${report.label} ${c.gray('·')} ${plural(report.changedFiles.length, 'file')} changed`;
  L.push(header);
  if (report.note) {
    L.push(`  ${c.gray(report.note)}`, '');
    return L.join('\n');
  }
  if (report.changedFiles.length === 0) {
    L.push(`  ${c.gray('Nothing to check.')}`, '');
    return L.join('\n');
  }
  L.push('');

  const bad = report.groups.filter((g) => g.status === 'out-of-sync');
  const skipped = report.groups.filter((g) => g.status === 'skipped');
  const good = report.groups.filter((g) => g.status === 'in-sync');

  for (const g of [...bad, ...skipped]) {
    const changed = g.blocks.filter((b) => b.state !== 'untouched').length;
    const behind = g.blocks.filter((b) => b.state === 'untouched').length;
    const icon = g.status === 'skipped' ? sym.skip() : sym.bad();
    const what = g.removed.length
      ? `${plural(g.removed.length, 'block')} removed, ${behind} left behind`
      : `${changed} of ${g.blocks.length} blocks changed, ${behind} left behind`;
    L.push(`${icon} ${c.bold(g.name)}  ${c.gray(what)}${g.status === 'skipped' ? c.gray('  (skipped)') : ''}`);
    const width = Math.max(...g.blocks.map((b) => blockLabel(b).length), ...g.removed.map((r) => r.file.length), 10);
    for (const b of g.blocks) {
      const label = pad(blockLabel(b), width);
      if (b.state === 'changed') L.push(`    ${sym.ok()} ${label}  ${c.green('changed')}`);
      else if (b.state === 'new') L.push(`    ${sym.ok()} ${label}  ${c.green('added')}`);
      else L.push(`    ${g.status === 'skipped' ? sym.skip() : sym.bad()} ${c.bold(label)}  ${c.red('not updated')}${b.kind === 'file' ? c.gray(' (whole file)') : ''}`);
    }
    for (const r of g.removed) L.push(`    ${c.yellow('−')} ${pad(r.file, width)}  ${c.yellow(r.deleted ? 'file deleted' : 'block removed')}`);
    L.push('');
  }

  for (const r of report.rules) {
    const icon = r.severity === 'error' ? sym.bad() : r.severity === 'warn' ? sym.warn() : sym.skip();
    const tag = r.severity === 'warn' ? c.yellow('  (warning)') : r.severity === 'skipped' ? c.gray('  (skipped)') : '';
    L.push(`${icon} ${c.bold(r.name)}${tag}`);
    const shown = r.triggers.slice(0, 5);
    for (const t of shown) L.push(`    ${c.gray('changed')}  ${t}`);
    if (r.triggers.length > shown.length) L.push(`    ${c.gray(`…and ${r.triggers.length - shown.length} more`)}`);
    L.push(`    ${c.gray('expected')} ${c.bold(r.expected)}${r.exists === false ? c.gray('  (no such file yet)') : ''}`);
    if (r.message) L.push(`    ${c.cyan(r.message)}`);
    L.push('');
  }

  for (const p of report.problems) {
    const icon = p.severity === 'error' ? sym.bad() : sym.warn();
    L.push(`${icon} ${p.file}:${p.line}  ${p.message}`);
  }
  if (report.problems.length) L.push('');

  if (good.length) {
    if (verbose) {
      for (const g of good) L.push(`${sym.ok()} ${g.name}  ${c.gray(`all ${plural(g.blocks.length, 'block')} updated together`)}`);
    } else {
      L.push(`${sym.ok()} ${c.gray(`in sync:`)} ${good.map((g) => g.name).join(', ')}`);
    }
    L.push('');
  }

  if (report.hints.length) {
    L.push(`${sym.hint()} ${c.cyan('history says these usually change together')} ${c.gray('(hint only, not enforced)')}`);
    const w = Math.max(...report.hints.map((h) => h.from.length));
    for (const h of report.hints) {
      L.push(`    ${pad(h.from, w)} ${sym.arrow()} ${c.bold(h.to)}  ${c.gray(`${h.together}/${h.total} commits, ${pct(h.confidence)}`)}`);
    }
    L.push('');
  }

  const groupFails = bad.length;
  const ruleFails = report.rules.filter((r) => r.severity === 'error').length;
  const problemFails = report.problems.filter((p) => p.severity === 'error').length;
  if (report.ok) {
    const checked = report.groups.length + report.rules.length;
    L.push(`${sym.ok()} ${c.green(c.bold('in lockstep'))}${checked || report.groups.length ? '' : c.gray(' (no linked code touched)')}`);
  } else {
    const parts = [];
    if (groupFails) parts.push(plural(groupFails, 'group'));
    if (ruleFails) parts.push(plural(ruleFails, 'rule'));
    if (problemFails) parts.push(plural(problemFails, 'marker problem'));
    L.push(`${sym.bad()} ${c.red(c.bold(`out of lockstep: ${parts.join(', ')}`))}`);
    const names = [...bad.map((g) => g.name), ...report.rules.filter((r) => r.severity === 'error').map((r) => r.name)];
    if (names.length) {
      L.push(c.gray('  Update the files above, or skip on purpose with a commit-message trailer:'));
      L.push(`    ${c.cyan(`Lockstep-Skip: ${names.join(', ')}`)}`);
    }
  }
  L.push('');
  return L.join('\n');
}

const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => esc(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

export function renderCheckGithub(report) {
  const L = [];
  for (const g of report.groups) {
    if (g.status !== 'out-of-sync') continue;
    const changed = g.blocks.filter((b) => b.state !== 'untouched').map(blockLabel);
    const removed = g.removed.map((r) => `${r.file} (removed)`);
    for (const b of g.blocks.filter((x) => x.state === 'untouched')) {
      const loc = b.kind === 'file' ? `file=${escProp(b.file)}` : `file=${escProp(b.file)},line=${b.start},endLine=${b.end}`;
      L.push(`::error ${loc},title=${escProp(`lockstep: ${g.name} out of sync`)}::${esc(`This block is linked to ${[...changed, ...removed].join(', ')}, which changed, but this one did not. Update it, or add "Lockstep-Skip: ${g.name}" to a commit message.`)}`);
    }
  }
  for (const r of report.rules) {
    if (r.severity === 'skipped') continue;
    const level = r.severity === 'error' ? 'error' : 'warning';
    for (const t of r.triggers.slice(0, 20)) {
      L.push(`::${level} file=${escProp(t)},title=${escProp(`lockstep rule: ${r.name}`)}::${esc(`Changing this file requires a change matching ${r.expected}${r.exists === false ? ' (no such file exists yet)' : ''}.${r.message ? ' ' + r.message : ''}`)}`);
    }
  }
  for (const p of report.problems) {
    L.push(`::${p.severity === 'error' ? 'error' : 'warning'} file=${escProp(p.file)},line=${p.line},title=lockstep marker::${esc(p.message)}`);
  }
  for (const h of report.hints) {
    L.push(`::notice file=${escProp(h.from)},title=${escProp('lockstep hint')}::${esc(`${h.to} changed together with this file in ${h.together}/${h.total} past commits (${pct(h.confidence)}) but is not part of this change.`)}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderMarkdownSummary(report));
    } catch {
      /* summary is best effort */
    }
  }
  L.push(report.ok ? 'lockstep: in lockstep ✔' : 'lockstep: out of lockstep ✖ (see annotations)');
  return L.join('\n') + '\n';
}

export function renderMarkdownSummary(report) {
  const L = [`## ${report.ok ? '✅' : '❌'} lockstep: ${report.ok ? 'in lockstep' : 'out of lockstep'}`, ''];
  const bad = report.groups.filter((g) => g.status !== 'in-sync');
  if (bad.length) {
    L.push('| Group | Block | State |', '| --- | --- | --- |');
    for (const g of bad) {
      for (const b of g.blocks) L.push(`| \`${g.name}\` | \`${blockLabel(b)}\` | ${b.state === 'untouched' ? (g.status === 'skipped' ? '↷ skipped' : '❌ not updated') : '✅ ' + b.state} |`);
      for (const r of g.removed) L.push(`| \`${g.name}\` | \`${r.file}\` | ➖ removed |`);
    }
    L.push('');
  }
  if (report.rules.length) {
    L.push('| Rule | Changed | Expected |', '| --- | --- | --- |');
    for (const r of report.rules) L.push(`| ${r.severity === 'error' ? '❌' : r.severity === 'warn' ? '⚠️' : '↷'} \`${r.name}\` | ${r.triggers.slice(0, 3).map((t) => `\`${t}\``).join('<br>')} | \`${r.expected}\` |`);
    L.push('');
  }
  if (report.hints.length) {
    L.push('<details><summary>History hints (not enforced)</summary>', '');
    for (const h of report.hints) L.push(`- \`${h.from}\` → \`${h.to}\`: ${h.together}/${h.total} commits (${pct(h.confidence)})`);
    L.push('', '</details>', '');
  }
  return L.join('\n') + '\n';
}

export { pct, plural, pad };
