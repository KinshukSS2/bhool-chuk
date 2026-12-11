import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoRoot, listFiles, LockstepError } from './git.js';
import { loadConfig, writeConfig, readRawConfig, CONFIG_FILES, SCHEMA_URL, DEFAULTS } from './config.js';
import { runCheck } from './check.js';
import { scanSnapshot, blockLabel } from './markers.js';
import { mineHistory, couplings, pairsView } from './mine.js';
import { ruleCovers, rulesForFile } from './rules.js';
import { installHook, uninstallHook } from './hook.js';
import { c, sym, pct, plural, pad, renderCheckPretty, renderCheckGithub } from './format.js';

const VERSION = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;

// lockstep:begin cli-commands
const HELP = `
${'lockstep'} — catch the "changed it here, forgot it there" bugs before they're committed.

Usage
  lockstep check [--staged | --working | --base <ref> [--head <ref>]]
                 [--format pretty|json|github] [--skip <names>] [--no-hints] [--verbose]
  lockstep list [--json]                  every linked group and rule in the repo
  lockstep lint [--json]                  find broken or lonely markers
  lockstep related <file> [--json]        what else must change when <file> changes
  lockstep mine [--suggest | --write]     learn which files change together from git history
                [--min-support N] [--min-confidence X] [--lookback N] [--all] [--json]
  lockstep init                           write a config and install the commit hook
  lockstep hook install | uninstall       manage the commit-msg hook

Link code with markers, in any language's comments (two or more files, same name):
  start a block:  // lockstep:begin user-roles
  end a block:    // lockstep:end user-roles
  whole file:     # lockstep:file api-schema

Link paths with rules in lockstep.config.json:
  { "rules": [{ "when": "src/models/<name>.ts", "then": "docs/models/<name>.md" }] }

Skip on purpose: add "Lockstep-Skip: user-roles" (or "all") to the commit message.

Exit codes: 0 in lockstep · 1 out of lockstep · 2 usage or git error
`;
// lockstep:end cli-commands

function parseArgs(argv) {
  const args = { _: [] };
  const valued = new Set(['base', 'head', 'format', 'skip', 'message-file', 'min-support', 'min-confidence', 'lookback', 'limit', 'max-commit-size']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      args._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      let [k, v] = a.slice(2).split(/=(.*)/s);
      if (k.startsWith('no-') && v === undefined) {
        args[k.slice(3)] = false;
        continue;
      }
      if (valued.has(k) && v === undefined) {
        v = argv[++i];
        if (v === undefined) throw new LockstepError(`--${k} needs a value.`);
      }
      args[k] = v === undefined ? true : v;
    } else if (a === '-h') args.help = true;
    else if (a === '-v' || a === '-V') args.version = true;
    else if (a === '-q') args.quiet = true;
    else args._.push(a);
  }
  return args;
}

const num = (v, name) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new LockstepError(`--${name} must be a number.`);
  return n;
};

export async function main(argv) {
  const args = parseArgs(argv);
  if (args.version) return print(VERSION), 0;
  const cmd = args._[0] && !args._[0].startsWith('-') ? args._.shift() : 'check';
  if (args.help || cmd === 'help') return print(HELP), 0;

  const root = repoRoot();
  const config = loadConfig(root);
  switch (cmd) {
    case 'check':
      return cmdCheck(root, config, args);
    case 'list':
    case 'ls':
      return cmdList(root, config, args);
    case 'lint':
      return cmdLint(root, config, args);
    case 'related':
    case 'why':
      return cmdRelated(root, config, args);
    case 'mine':
      return cmdMine(root, config, args);
    case 'init':
      return cmdInit(root, config, args);
    case 'hook':
      return cmdHook(root, args);
    default:
      throw new LockstepError(`Unknown command "${cmd}". Run "lockstep --help".`);
  }
}

function print(s) {
  process.stdout.write(s.endsWith('\n') ? s : s + '\n');
}

function cmdCheck(root, config, args) {
  let mode = 'auto';
  if (args.staged) mode = 'staged';
  if (args.working) mode = 'working';
  const format = args.format || (process.env.GITHUB_ACTIONS && args.base ? 'github' : 'pretty');
  const report = runCheck(root, config, {
    mode,
    base: args.base,
    head: args.head,
    messageFile: args['message-file'],
    skip: args.skip ? [args.skip] : [],
    hints: args.hints,
  });
  if (format === 'json') print(JSON.stringify(report, null, 2));
  else if (format === 'github') print(renderCheckGithub(report));
  else if (!(args.quiet && report.ok)) {
    const text = renderCheckPretty(report, { verbose: args.verbose });
    // From a git hook, stdout may be swallowed by GUIs; stderr is shown more reliably.
    if (args['message-file']) process.stderr.write(text + '\n');
    else print(text);
  }
  return report.ok ? 0 : 1;
}

function cmdList(root, config, args) {
  const { byGroup, problems } = scanSnapshot(root, { kind: 'worktree' }, { ignore: config.ignore });
  if (args.json) {
    print(JSON.stringify({ groups: Object.fromEntries([...byGroup].map(([k, v]) => [k, v.map(({ group, ...b }) => ({ ...b, end: b.end === Infinity ? null : b.end }))])), rules: config.rules, problems }, null, 2));
    return 0;
  }
  if (byGroup.size === 0 && config.rules.length === 0) {
    print(`${c.gray('No linked code yet.')} Add markers like ${c.cyan('// lockstep:begin my-group')} … ${c.cyan('// lockstep:end my-group')},\nor run ${c.cyan('lockstep mine')} to see what your history says should be linked.`);
    return 0;
  }
  if (byGroup.size) {
    print(c.bold(`${plural(byGroup.size, 'group')}`));
    for (const [name, blocks] of byGroup) {
      const lonely = blocks.length === 1 ? c.yellow('  only one block') : '';
      print(`  ${c.cyan(name)}${lonely}`);
      for (const b of blocks) print(`    ${blockLabel(b)}${b.kind === 'file' ? c.gray('  (whole file)') : ''}`);
    }
  }
  if (config.rules.length) {
    print('');
    print(c.bold(`${plural(config.rules.length, 'rule')}`));
    for (const r of config.rules) {
      print(`  ${c.cyan(r.name)}${r.severity === 'warn' ? c.yellow('  (warn)') : ''}`);
      print(`    ${c.gray('when')} ${r.when.join(', ')}${r.unless.length ? c.gray('  unless ') + r.unless.join(', ') : ''}`);
      print(`    ${c.gray('then')} ${r.then.join(', ')}${r.ifExists ? c.gray('  (if it exists)') : ''}`);
    }
  }
  if (problems.length) print(`\n${sym.warn()} ${plural(problems.length, 'marker problem')}, run ${c.cyan('lockstep lint')}`);
  return 0;
}

function cmdLint(root, config, args) {
  const { byGroup, problems } = scanSnapshot(root, { kind: 'worktree' }, { ignore: config.ignore });
  const all = [...problems];
  for (const [name, blocks] of byGroup) {
    if (blocks.length === 1) {
      const b = blocks[0];
      all.push({ file: b.file, line: b.kind === 'file' ? b.markerLine : b.start, severity: 'warn', message: `Group "${name}" has only one block, so nothing is linked to it. Typo in the name?` });
    }
  }
  all.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  if (args.json) print(JSON.stringify({ problems: all }, null, 2));
  else if (all.length === 0) print(`${sym.ok()} ${plural(byGroup.size, 'group')}, all markers look good`);
  else for (const p of all) print(`${p.severity === 'error' ? sym.bad() : sym.warn()} ${p.file}:${p.line}  ${p.message}`);
  return all.some((p) => p.severity === 'error') ? 1 : 0;
}

function cmdRelated(root, config, args) {
  const input = args._[0];
  if (!input) throw new LockstepError('Usage: lockstep related <file>');
  const file = path.relative(root, path.resolve(process.cwd(), input)).split(path.sep).join('/');
  const snapshot = { kind: 'worktree' };
  const allFiles = listFiles(root, snapshot);
  const { blocks, byGroup } = scanSnapshot(root, snapshot, { ignore: config.ignore });
  const mine = blocks.filter((b) => b.file === file);
  const linked = mine.map((b) => ({ block: b, partners: byGroup.get(b.group).filter((x) => x !== b) }));
  const { triggers, requiredBy } = rulesForFile(config.rules, file, allFiles);
  let history = [];
  if (args.history !== false) {
    const mined = mineHistory(root, { ...config.mine, useCache: true });
    history = couplings(mined, { minSupport: config.mine.minSupport, minConfidence: Math.min(config.mine.minConfidence, 0.5) })
      .filter((x) => x.from === file)
      .slice(0, Number(args.limit) || 10);
  }

  if (args.json) {
    print(JSON.stringify({
      file,
      groups: linked.map((l) => ({ group: l.block.group, block: blockLabel(l.block), partners: l.partners.map(blockLabel) })),
      rules: triggers.map((t) => ({ rule: t.rule.name, expected: t.expected })),
      requiredBy: requiredBy.map((r) => ({ rule: r.rule.name, sources: r.sources || null })),
      history,
    }, null, 2));
    return 0;
  }

  print(`${c.bold('If you change')} ${c.cyan(file)}${c.bold(', also look at:')}\n`);
  let any = false;
  for (const { block, partners } of linked) {
    any = true;
    print(`  ${c.bold(block.group)}  ${c.gray(`(your block: ${block.kind === 'file' ? 'whole file' : `lines ${block.start}-${block.end}`})`)}`);
    if (!partners.length) print(`    ${c.yellow('nothing else is in this group yet')}`);
    for (const p of partners) print(`    ${sym.arrow()} ${blockLabel(p)}`);
  }
  for (const t of triggers) {
    any = true;
    print(`  ${c.bold(t.rule.name)}  ${c.gray(`(rule, ${t.rule.severity})`)}`);
    for (const e of t.expected) {
      if (e.files.length) e.files.forEach((f) => print(`    ${sym.arrow()} ${f}`));
      else print(`    ${sym.arrow()} ${e.pattern} ${c.gray('(nothing matches yet)')}`);
    }
  }
  for (const r of requiredBy) {
    any = true;
    print(`  ${c.bold(r.rule.name)}  ${c.gray('(rule: this file must change when these do)')}`);
    if (r.sources) r.sources.forEach((s) => print(`    ${c.gray('←')} ${s}`));
    else print(`    ${c.gray('←')} ${r.rule.when.join(', ')}`);
  }
  if (history.length) {
    any = true;
    print(`  ${c.bold('history')}  ${c.gray('(how often they changed in the same commit)')}`);
    const w = Math.max(...history.map((h) => h.to.length));
    for (const h of history) print(`    ${sym.arrow()} ${pad(h.to, w)}  ${bar(h.confidence)} ${c.gray(`${pct(h.confidence)} · ${h.together}/${h.total} commits`)}`);
  }
  if (!any) print(`  ${c.gray('Nothing linked, and no strong pattern in git history.')}`);
  print('');
  return 0;
}

function bar(x, width = 10) {
  const n = Math.round(x * width);
  return c.cyan('█'.repeat(n)) + c.gray('░'.repeat(width - n));
}

function cmdMine(root, config, args) {
  const opts = {
    ...config.mine,
    lookback: args.lookback ? num(args.lookback, 'lookback') : config.mine.lookback,
    maxCommitSize: args['max-commit-size'] ? num(args['max-commit-size'], 'max-commit-size') : config.mine.maxCommitSize,
  };
  const thresholds = {
    minSupport: args['min-support'] ? num(args['min-support'], 'min-support') : config.mine.minSupport,
    minConfidence: args['min-confidence'] ? num(args['min-confidence'], 'min-confidence') : config.mine.minConfidence,
  };
  const mined = mineHistory(root, { ...opts, useCache: args.cache !== false });
  const { blocks } = scanSnapshot(root, { kind: 'worktree' }, { ignore: config.ignore });
  const groupsOf = new Map();
  for (const b of blocks) {
    if (!groupsOf.has(b.file)) groupsOf.set(b.file, new Set());
    groupsOf.get(b.file).add(b.group);
  }
  const covered = (a, b) => {
    const ga = groupsOf.get(a);
    const gb = groupsOf.get(b);
    if (ga && gb && [...ga].some((g) => gb.has(g))) return true;
    return ruleCovers(config.rules, a, b);
  };
  const directed = couplings(mined, thresholds).map((d) => ({ ...d, covered: covered(d.from, d.to) }));
  const pairs = pairsView(directed).map((p) => ({ ...p, covered: p.directions.every((d) => d.covered) }));
  const visible = args.all ? pairs : pairs.filter((p) => !p.covered);
  const limit = args.limit ? num(args.limit, 'limit') : 25;

  const suggestions = [];
  for (const p of visible) {
    for (const d of p.directions) {
      if (d.covered) continue;
      suggestions.push({
        name: `${shortName(d.from)} -> ${shortName(d.to)}`,
        when: d.from,
        then: d.to,
        severity: 'warn',
        message: `Changed together in ${d.together}/${d.total} commits (${pct(d.confidence)}).`,
      });
    }
  }

  if (args.json) {
    print(JSON.stringify({ head: mined.head, commits: mined.commits, thresholds, pairs: visible.slice(0, limit), suggestions: suggestions.slice(0, limit) }, null, 2));
    return 0;
  }
  if (args.suggest) {
    print(JSON.stringify(suggestions.slice(0, limit), null, 2));
    return 0;
  }
  if (args.write) {
    const file = config.file || path.join(root, CONFIG_FILES[0]);
    const raw = config.file ? readRawConfig(file) : { $schema: SCHEMA_URL, rules: [] };
    raw.rules = raw.rules || [];
    const existing = new Set(raw.rules.map((r) => `${r.when}\0${r.then}`));
    const fresh = suggestions.slice(0, limit).filter((s) => !existing.has(`${s.when}\0${s.then}`));
    raw.rules.push(...fresh);
    if (path.basename(file) === 'package.json') {
      const pkg = JSON.parse(readFileSync(file, 'utf8'));
      pkg.lockstep = raw;
      writeConfig(file, pkg);
    } else writeConfig(file, raw);
    print(`${sym.ok()} added ${plural(fresh.length, 'rule')} to ${path.relative(root, file)} ${c.gray('(as warnings; change "severity" to "error" to enforce)')}`);
    return 0;
  }

  if (!mined.commits) {
    print(c.gray('No commit history to learn from yet.'));
    return 0;
  }
  const uncovered = pairs.filter((p) => !p.covered).length;
  print(`${c.bold('lockstep mine')} ${c.gray('·')} ${plural(mined.commits, 'commit')} ${c.gray('·')} min ${thresholds.minSupport} commits together, ${pct(thresholds.minConfidence)} confidence\n`);
  if (!visible.length) {
    print(pairs.length ? `${sym.ok()} all ${plural(pairs.length, 'strong coupling')} are already covered by markers or rules` : c.gray('No strong couplings found. Try --min-confidence 0.5 or --min-support 2.'));
    return 0;
  }
  for (const p of visible.slice(0, limit)) {
    const [d1, d2] = p.directions.sort((x, y) => y.confidence - x.confidence);
    const both = d2 && Math.abs(d1.confidence - d2.confidence) < 0.05;
    const arrow = both ? '⇄' : '→';
    const tag = p.covered ? c.green('  covered') : '';
    print(`  ${bar(d1.confidence)} ${c.bold(pct(d1.confidence).padStart(4))}  ${d1.from} ${c.gray(arrow)} ${d1.to}${tag}`);
    print(`  ${' '.repeat(16)}${c.gray(`${d1.together} of ${d1.total} commits that touched ${path.basename(d1.from)} also touched ${path.basename(d1.to)}`)}`);
  }
  if (visible.length > limit) print(c.gray(`  …and ${visible.length - limit} more (--limit N)`));
  print('');
  print(`${uncovered} not linked yet. ${c.gray('Next:')}`);
  print(`  ${c.cyan('lockstep mine --write')}   ${c.gray('add them to lockstep.config.json as warning rules')}`);
  print(`  ${c.cyan('lockstep mine --suggest')} ${c.gray('print them as JSON to edit by hand')}`);
  print(`  ${c.gray('or link the exact lines with')} ${c.cyan('lockstep:begin')}/${c.cyan('end')} ${c.gray('markers')}`);
  return 0;
}

function shortName(f) {
  return path.basename(f).replace(/\.[^.]+$/, '') || f;
}

function cmdInit(root, config, args) {
  let wrote = null;
  if (!config.file) {
    const file = path.join(root, CONFIG_FILES[0]);
    writeConfig(file, {
      $schema: SCHEMA_URL,
      ignore: [],
      rules: [],
      hints: { enabled: true, minConfidence: DEFAULTS.hints.minConfidence },
    });
    wrote = file;
    print(`${sym.ok()} created ${path.relative(root, file)}`);
  } else {
    print(`${sym.ok()} using ${path.relative(root, config.file)}`);
  }
  if (args.hook !== false) {
    const r = installHook(root);
    print(`${sym.ok()} commit-msg hook ${r.action}: ${c.gray(path.relative(root, r.file) || r.file)}`);
  }
  const reloaded = wrote ? loadConfig(root) : config;
  const mined = mineHistory(root, { ...reloaded.mine, useCache: true });
  const top = pairsView(couplings(mined, reloaded.mine)).slice(0, 5);
  print('');
  if (top.length) {
    print(`${sym.hint()} ${c.cyan(`Your git history (${plural(mined.commits, 'commit')}) says these files move together:`)}`);
    for (const p of top) print(`    ${pct(p.strength).padStart(4)}  ${p.a} ${c.gray('⇄')} ${p.b}`);
    print(`  Run ${c.cyan('lockstep mine')} to see them all and ${c.cyan('lockstep mine --write')} to turn them into rules.`);
  }
  print(`\nNext: link code that must change together:\n  ${c.cyan('// lockstep:begin my-group')}\n  ${c.gray('…code…')}\n  ${c.cyan('// lockstep:end my-group')}\n…in two or more files. Then just commit as usual.`);
  return 0;
}

function cmdHook(root, args) {
  const sub = args._[0];
  if (sub === 'install') {
    const r = installHook(root);
    print(`${sym.ok()} commit-msg hook ${r.action}: ${r.file}${r.husky ? c.gray(' (husky)') : ''}`);
    return 0;
  }
  if (sub === 'uninstall') {
    const r = uninstallHook(root);
    print(`${sym.ok()} ${r.action}: ${r.file}`);
    return 0;
  }
  throw new LockstepError('Usage: lockstep hook install | uninstall');
}

export function existsConfig(root) {
  return CONFIG_FILES.some((f) => existsSync(path.join(root, f)));
}
