import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** This package's folder. */
export const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The repository's packages folder. */
export const packages = path.resolve(here, '..');

/**
 * Node 22.12 and later can require() an ES module, which would hide a missing
 * CommonJS build. This turns that off, so a require() here behaves as it does
 * on Node 18 and 20. (Older versions don't know the flag, and don't need it.)
 */
export const withoutRequireOfEsModules = process.allowedNodeEnvironmentFlags.has(
  '--experimental-require-module',
)
  ? ['--no-experimental-require-module']
  : [];

/** Run a command to its end and say how it went. */
export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: here,
      ...options,
      // Not this process's own Node options: the test runner sets some.
      env: { ...process.env, NODE_OPTIONS: '', ...options.env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/** Run a Node script. */
export const node = (args, options) => run(process.execPath, args, options);

/** A stand-in for the ingest server, on this machine. */
export async function startSink() {
  const events = [];
  const server = http.createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => (raw += chunk));
    request.on('end', () => {
      events.push(JSON.parse(raw));
      response.writeHead(200).end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    events,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/**
 * Put a package into an app's node_modules as npm would: the files it would
 * publish, and nothing else. (Linked from its folder in this repository, the
 * package would bring that folder's own development copy of NestJS with it,
 * and the app would run with two.)
 */
export async function installAsPublished(name, app) {
  const from = path.join(packages, name);
  const listed = await run('npm', ['pack', '--dry-run', '--json'], { cwd: from });
  assert.equal(listed.code, 0, listed.stderr);
  const to = path.join(app, 'node_modules', '@catch.dev', name);
  rmSync(to, { recursive: true, force: true });
  for (const { path: file } of JSON.parse(listed.stdout)[0].files) {
    mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    copyFileSync(path.join(from, file), path.join(to, file));
  }
}
