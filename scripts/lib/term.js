// Shared ANSI parsing and SVG rendering for the README image and the demo video.

export const palette = {
  fg: '#e6e6ef', bg: '#16161e', bar: '#1f1f2b', dim: '#7a7a92',
  31: '#ff6b81', 32: '#5fe3a1', 33: '#ffd166', 34: '#7aa2ff', 35: '#d68bff', 36: '#5ccfe6', 90: '#7a7a92',
};

export const FONT_STACK = "'JetBrains Mono','SF Mono',Menlo,Consolas,'DejaVu Sans Mono',monospace";

export function parseAnsi(line) {
  const spans = [];
  let state = { bold: false, dim: false, color: null };
  const re = /\x1b\[([\d;]*)m/g;
  let last = 0;
  let m;
  while ((m = re.exec(line))) {
    if (m.index > last) spans.push({ text: line.slice(last, m.index), ...state });
    for (const code of (m[1] || '0').split(';').map(Number)) {
      if (code === 0) state = { bold: false, dim: false, color: null };
      else if (code === 1) state = { ...state, bold: true };
      else if (code === 2) state = { ...state, dim: true };
      else if (code === 22) state = { ...state, bold: false, dim: false };
      else if (code === 39) state = { ...state, color: null };
      else if (palette[code]) state = { ...state, color: code };
    }
    last = re.lastIndex;
  }
  if (last < line.length) spans.push({ text: line.slice(last), ...state });
  return spans;
}

export const visibleLength = (line) => [...line.replace(/\x1b\[[\d;]*m/g, '')].length;

export const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function textLine(spans, x, y) {
  const tspans = spans
    .filter((s) => s.text.length)
    .map((s) => {
      const fill = s.color ? palette[s.color] : s.dim ? palette.dim : palette.fg;
      const attrs = [`fill="${fill}"`];
      if (s.bold) attrs.push('font-weight="700"');
      if (s.dim && s.color) attrs.push('opacity="0.75"');
      return `<tspan ${attrs.join(' ')}>${esc(s.text)}</tspan>`;
    })
    .join('');
  return `<text x="${x}" y="${y}" xml:space="preserve">${tspans}</text>`;
}

/**
 * A terminal window as an SVG fragment.
 * lines: ANSI strings. Returns { svg, width, height }.
 */
export function terminalWindow(lines, { font = 15, cols, rows, title = '', x = 0, y = 0, cursor = null } = {}) {
  const charW = font * 0.602;
  const lineH = font * 1.5;
  const padX = Math.round(font * 1.45);
  const bar = Math.round(font * 2.4);
  const padTop = bar + Math.round(font * 1.1);
  const padBottom = Math.round(font * 1.45);
  const nCols = cols ?? Math.max(60, ...lines.map(visibleLength));
  const nRows = rows ?? lines.length;
  const width = Math.ceil(nCols * charW + padX * 2);
  const height = Math.ceil(padTop + nRows * lineH + padBottom);
  const r = Math.round(font * 0.8);
  const parts = [
    `<g transform="translate(${x},${y})" font-family="${FONT_STACK}" font-size="${font}">`,
    `<rect width="${width}" height="${height}" rx="${r}" fill="${palette.bg}"/>`,
    `<rect width="${width}" height="${bar}" rx="${r}" fill="${palette.bar}"/>`,
    `<rect y="${bar - r}" width="${width}" height="${r}" fill="${palette.bar}"/>`,
    ...[0, 1, 2].map((i) => `<circle cx="${padX + i * font * 1.33}" cy="${bar / 2}" r="${font * 0.4}" fill="${['#ff5f57', '#febc2e', '#28c840'][i]}"/>`),
    `<text x="${width / 2}" y="${bar / 2 + font * 0.33}" text-anchor="middle" fill="${palette.dim}" font-size="${Math.round(font * 0.87)}">${esc(title)}</text>`,
  ];
  lines.slice(0, nRows).forEach((line, i) => {
    const ty = (padTop + (i + 0.8) * lineH).toFixed(1);
    parts.push(textLine(parseAnsi(line), padX, ty));
  });
  if (cursor) {
    const cx = padX + cursor.col * charW;
    const cy = padTop + cursor.row * lineH + lineH * 0.12;
    parts.push(`<rect x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" width="${(charW * 0.92).toFixed(1)}" height="${(lineH * 0.82).toFixed(1)}" fill="${palette[35]}" opacity="0.85"/>`);
  }
  parts.push('</g>');
  return { svg: parts.join('\n'), width, height };
}

/** Standalone terminal SVG (README image). */
export function terminalSvg(lines, opts = {}) {
  const t = terminalWindow(lines, opts);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${t.width}" height="${t.height}" viewBox="0 0 ${t.width} ${t.height}">\n${t.svg}\n</svg>\n`;
}
