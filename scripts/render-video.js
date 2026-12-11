#!/usr/bin/env node
// Render docs/demo.mp4: a ~30s 1080p launch video with an original synthesized soundtrack.
// Every terminal line in it is real output, captured by running the commands in a demo repo.
//
//   node scripts/render-video.js [--repo github.com/you/repo] [--out docs/demo.mp4]
//
// Needs: git, ffmpeg (libx264), and Chrome/Chromium for rasterizing frames.
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { terminalWindow, esc, FONT_STACK, palette } from './lib/term.js';
import { soundtrack } from './lib/audio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const PKG = JSON.parse(execFileSync('node', ['-p', 'JSON.stringify(require("./package.json"))'], { cwd: ROOT, encoding: 'utf8' }));
const BRAND = arg('brand', PKG.name);
const REPO = arg('repo', `github.com/KinshukSS2/${PKG.name}`);
const INSTALL = arg('install', `npm i -D ${PKG.name}`);
const OUT = path.resolve(ROOT, arg('out', 'docs/demo.mp4'));
const KEEP = process.argv.includes('--keep');

const W = 1920;
const H = 1080;
const TERM = { font: 25, cols: 80, rows: 18 };

// ─── 1. Run the real demo and capture output ─────────────────────────────────

const work = mkdtempSync(path.join(tmpdir(), 'lockstep-video-'));
const repoDir = path.join(work, 'repo');
const binDir = path.join(work, 'bin');
const frameDir = path.join(work, 'frames');
mkdirSync(repoDir);
mkdirSync(binDir);
mkdirSync(frameDir);
writeFileSync(path.join(binDir, 'lockstep'), `#!/bin/sh\nexec node "${ROOT}/bin/lockstep.js" "$@"\n`);
chmodSync(path.join(binDir, 'lockstep'), 0o755);
execFileSync('bash', [path.join(ROOT, 'examples/setup-demo-repo.sh'), repoDir], { stdio: 'ignore' });

const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}`, FORCE_COLOR: '1', NO_COLOR: '', LOCKSTEP_SKIP: '', LOCKSTEP_DISABLE: '' };
const sh = (cmd) => spawnSync('bash', ['-c', `${cmd} 2>&1`], { cwd: repoDir, env, encoding: 'utf8' }).stdout;
const capture = (cmd) => sh(cmd).replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '').split('\n');

const scenes = [
  {
    caption: ['One enum. Three languages.', 'Linked by a comment.'],
    comment: 'the same list lives in Python, TypeScript and the docs',
    cmd: 'lockstep list',
    hold: 3.2,
  },
  {
    caption: ['Change one side, forget the others…', 'commit blocked.'],
    accent: palette[31],
    comment: 'add REFUNDED to the backend enum… and nothing else',
    before: () => {
      sh(`sed -i 's/    SHIPPED = "shipped"/    SHIPPED = "shipped"\\n    REFUNDED = "refunded"/' server/models/order.py`);
      sh(`echo '# refunds endpoint' >> server/api.py`);
    },
    cmd: 'git commit -am "Add refunded orders"',
    hold: 6.0,
  },
  {
    caption: ['Update them all…', 'in lockstep.'],
    accent: palette[32],
    comment: 'update the TypeScript type, the labels, the docs and the client',
    before: () => {
      sh(`sed -i "s/'pending' | 'paid' | 'shipped'/'pending' | 'paid' | 'shipped' | 'refunded'/" web/src/order.ts`);
      sh(`sed -i "s/  shipped: 'On its way',/  shipped: 'On its way',\\n  refunded: 'Refunded',/" web/src/order.ts`);
      sh(`sed -i 's/^| shipped | handed to the carrier      |/| shipped | handed to the carrier      |\\n| refunded| money returned            |/' docs/orders.md`);
      sh(`echo '// refunds' >> web/src/client.ts`);
    },
    cmd: 'git commit -am "Add refunded orders"',
    hold: 3.4,
  },
  {
    caption: ['It also learns links', 'from your git history.'],
    accent: palette[36],
    comment: 'which files keep changing together?',
    cmd: 'lockstep mine',
    hold: 4.4,
  },
];
for (const s of scenes) {
  s.before?.();
  s.output = capture(s.cmd);
}

// ─── 2. Build the timeline ───────────────────────────────────────────────────

const frames = []; // { svg, duration }
const events = []; // { t, type }
let now = 0;
const push = (svg, duration) => {
  frames.push({ svg, duration });
  now += duration;
};
const ev = (type, offset = 0) => events.push({ t: now + offset, type });

const PROMPT = '\x1b[1;35m$\x1b[0m ';
const comment = (t) => `\x1b[2m# ${t}\x1b[0m`;

function background(extra = '') {
  return `<defs>
  <radialGradient id="g1" cx="18%" cy="12%" r="70%"><stop offset="0" stop-color="#3b1d6e" stop-opacity="0.9"/><stop offset="1" stop-color="#0b0b12" stop-opacity="0"/></radialGradient>
  <radialGradient id="g2" cx="88%" cy="95%" r="60%"><stop offset="0" stop-color="#0f4c5c" stop-opacity="0.8"/><stop offset="1" stop-color="#0b0b12" stop-opacity="0"/></radialGradient>
  <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="18" stdDeviation="24" flood-color="#000" flood-opacity="0.55"/></filter>
</defs>
<rect width="${W}" height="${H}" fill="#0b0b12"/>
<rect width="${W}" height="${H}" fill="url(#g1)"/>
<rect width="${W}" height="${H}" fill="url(#g2)"/>
${extra}`;
}

const wrap = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">\n${body}\n</svg>\n`;

function sceneFrame(scene, lines, cursor) {
  const visible = lines.length > TERM.rows ? lines.slice(lines.length - TERM.rows) : lines;
  const cur = cursor ? { col: cursor.col, row: cursor.row - (lines.length - visible.length) } : null;
  const probe = terminalWindow([], { ...TERM });
  const x = Math.round((W - probe.width) / 2);
  const y = 180;
  const t = terminalWindow(visible, { ...TERM, title: 'zsh — ~/shop', x, y, cursor: cur });
  const [c1, c2] = scene.caption;
  const caption = `<text x="${W / 2}" y="118" text-anchor="middle" font-family="Inter,'Helvetica Neue',Arial,sans-serif" font-size="50" font-weight="700" fill="#f4f4fb">${esc(c1)} <tspan fill="${scene.accent || palette[35]}">${esc(c2)}</tspan></text>`;
  const brand = `<text x="${W - 60}" y="${H - 40}" text-anchor="end" font-family="${FONT_STACK}" font-size="22" fill="#8b8ba7">${esc(BRAND)}</text>`;
  return wrap(background(`${caption}\n<g filter="url(#shadow)">${t.svg}</g>\n${brand}`));
}

function card({ title, lines, opacity = 1 }) {
  const body = [
    `<g opacity="${opacity}">`,
    `<text x="${W / 2}" y="${H / 2 - 40}" text-anchor="middle" font-family="${FONT_STACK}" font-size="128" font-weight="800" fill="#f4f4fb">${esc(title)}</text>`,
    ...lines.map((l, i) => `<text x="${W / 2}" y="${H / 2 + 60 + i * 62}" text-anchor="middle" font-family="${l.mono ? FONT_STACK : "Inter,'Helvetica Neue',Arial,sans-serif"}" font-size="${l.size || 40}" font-weight="${l.weight || 500}" fill="${l.color || '#c9c9dc'}">${esc(l.text)}</text>`),
    '</g>',
  ];
  return wrap(background(body.join('\n')));
}

// Title card
const titleCard = {
  title: BRAND,
  lines: [
    { text: 'catch “changed it here, forgot it there” bugs', size: 44, color: '#e6e6ef' },
    { text: 'before they’re committed', size: 34, color: '#8b8ba7' },
  ],
};
ev('boom');
for (const o of [0.15, 0.35, 0.6, 0.85]) push(card({ ...titleCard, opacity: o }), 0.07);
push(card(titleCard), 2.3);

// Scenes
let pr = 0x5eed;
const jitter = () => {
  pr = (pr * 1103515245 + 12345) & 0x7fffffff;
  return pr / 0x7fffffff;
};
for (const scene of scenes) {
  ev('whoosh', -0.1);
  const lines = [comment(scene.comment), PROMPT];
  push(sceneFrame(scene, lines, { row: 1, col: 2 }), 0.55);
  for (let i = 1; i <= scene.cmd.length; i++) {
    lines[1] = PROMPT + scene.cmd.slice(0, i);
    ev('key');
    push(sceneFrame(scene, lines, { row: 1, col: 2 + i }), 0.035 + jitter() * 0.045);
  }
  push(sceneFrame(scene, lines, { row: 1, col: 2 + scene.cmd.length }), 0.35);
  ev('enter');
  push(sceneFrame(scene, lines, null), 0.25);
  for (const line of scene.output) {
    lines.push(line);
    const plain = line.replace(/\x1b\[[\d;]*m/g, '');
    if (/out of lockstep/.test(plain)) ev('error');
    if (/^✔ in lockstep/.test(plain)) ev('success');
    push(sceneFrame(scene, lines, null), plain.trim() ? 0.045 : 0.02);
  }
  lines.push(PROMPT);
  push(sceneFrame(scene, lines, { row: lines.length - 1, col: 2 }), scene.hold);
}

// End card
ev('whoosh', -0.1);
ev('success', 0.15);
const endCard = {
  title: BRAND,
  lines: [
    { text: INSTALL, mono: true, size: 44, weight: 700, color: palette[36] },
    { text: REPO, mono: true, size: 34, color: '#e6e6ef' },
    { text: 'CLI: lockstep · zero dependencies · any language · MIT', size: 30, color: '#8b8ba7' },
  ],
};
for (const o of [0.2, 0.5, 0.8]) push(card({ ...endCard, opacity: o }), 0.07);
push(card(endCard), 3.6);
const duration = now;

// ─── 3. Rasterize unique frames with headless Chrome ────────────────────────

const chrome = ['google-chrome', 'chromium', 'chromium-browser', 'google-chrome-stable'].find((c) => spawnSync('which', [c]).status === 0);
if (!chrome) throw new Error('Chrome or Chromium is required to rasterize frames.');

const unique = new Map();
for (const f of frames) {
  const h = createHash('sha1').update(f.svg).digest('hex').slice(0, 16);
  f.png = path.join(frameDir, `${h}.png`);
  if (!unique.has(h)) {
    const svgFile = path.join(frameDir, `${h}.svg`);
    writeFileSync(svgFile, f.svg);
    unique.set(h, { svgFile, png: f.png });
  }
}
console.log(`${frames.length} frames (${unique.size} unique), ${duration.toFixed(1)}s`);

async function rasterize(jobs, concurrency = 8) {
  let next = 0;
  let done = 0;
  const worker = async (id) => {
    const profile = path.join(work, `chrome-${id}`);
    while (next < jobs.length) {
      const job = jobs[next++];
      await new Promise((resolve, reject) => {
        const p = spawn(chrome, [
          '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars', '--mute-audio',
          `--user-data-dir=${profile}`, `--window-size=${W},${H}`, '--force-device-scale-factor=1',
          `--screenshot=${job.png}`, `file://${job.svgFile}`,
        ], { stdio: 'ignore' });
        p.on('exit', (code) => (code === 0 && existsSync(job.png) ? resolve() : reject(new Error(`chrome failed on ${job.svgFile}`))));
      });
      done++;
      if (done % 20 === 0 || done === jobs.length) process.stdout.write(`\r  rendered ${done}/${jobs.length}`);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
  process.stdout.write('\n');
}
await rasterize([...unique.values()]);

// ─── 4. Soundtrack + encode ─────────────────────────────────────────────────

const wav = path.join(work, 'soundtrack.wav');
soundtrack(wav, duration, events, { beatStart: 2.6, beatEnd: duration - 3.4 });

const list = path.join(work, 'frames.txt');
writeFileSync(list, frames.map((f) => `file '${f.png}'\nduration ${f.duration.toFixed(4)}`).join('\n') + `\nfile '${frames.at(-1).png}'\n`);
mkdirSync(path.dirname(OUT), { recursive: true });
const ff = spawnSync('ffmpeg', [
  '-y', '-hide_banner', '-loglevel', 'error',
  '-f', 'concat', '-safe', '0', '-i', list,
  '-i', wav,
  '-vf', 'fps=30,format=yuv420p',
  '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'slow', '-crf', '18', '-tune', 'stillimage',
  '-c:a', 'aac', '-b:a', '192k', '-ar', '44100',
  '-t', duration.toFixed(3),
  '-movflags', '+faststart',
  OUT,
], { stdio: 'inherit' });
if (ff.status !== 0) throw new Error('ffmpeg failed');

if (KEEP) console.log(`work dir kept: ${work}`);
else rmSync(work, { recursive: true, force: true });
console.log(`wrote ${path.relative(ROOT, OUT)} (${duration.toFixed(1)}s, ${W}x${H}, H.264 + AAC)`);
