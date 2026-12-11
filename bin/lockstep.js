#!/usr/bin/env node
import { main } from '../src/cli.js';

// Exit quietly when piped into something that stops reading (e.g. `| head`).
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(process.exitCode ?? 0);
  throw err;
});

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    if (err && err.exitCode) {
      process.stderr.write(`lockstep: ${err.message}\n`);
      process.exitCode = err.exitCode;
    } else {
      process.stderr.write(`lockstep: unexpected error\n${err?.stack || err}\n`);
      process.exitCode = 2;
    }
  },
);
