import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * "moduleNameMapper" entries that send every import of the named packages to
 * the copies that the test package in `packageDir` itself depends on.
 *
 * Why: a test package tests an SDK package against a framework, and in an app
 * there is one copy of that framework for everything: the app, the SDK package
 * and the framework's own parts all load the same one. In this repository the
 * SDK package sits in its own folder and resolves its own (development) copy,
 * and which folder each version is installed in changes whenever a dependency
 * is added. Without this, a test can pass or fail by the layout of
 * node_modules, or quietly run against a version other than the one it names.
 */
export function pinned(packageDir, names) {
  const require = createRequire(path.resolve(packageDir, 'package.json'));
  const mapper = {};
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    mapper[`^${escaped}(/.*)?$`] = `${folderOf(name, require.resolve(name))}$1`;
  }
  return mapper;
}

/** The folder of the package a resolved file belongs to. */
function folderOf(name, file) {
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'package.json');
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === name) {
      return dir;
    }
  }
  throw new Error(`could not find the folder of ${name} from ${file}`);
}

/** The version of a package as the test package in `packageDir` resolves it. */
export function versionOf(packageDir, name) {
  const require = createRequire(path.resolve(packageDir, 'package.json'));
  const folder = folderOf(name, require.resolve(name));
  return JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')).version;
}
