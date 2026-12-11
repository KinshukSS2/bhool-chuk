#!/usr/bin/env node
// Render ANSI-colored terminal output (stdin) as a terminal-window SVG (stdout).
//   FORCE_COLOR=1 bash examples/demo.sh 2>&1 | node scripts/ansi-to-svg.js "title" > docs/demo.svg
import { readFileSync } from 'node:fs';
import { terminalSvg } from './lib/term.js';

const title = process.argv[2] || 'terminal';
const input = readFileSync(0, 'utf8').replace(/\r/g, '').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n');
process.stdout.write(terminalSvg(input.replace(/\n+$/, '').split('\n'), { title }));
