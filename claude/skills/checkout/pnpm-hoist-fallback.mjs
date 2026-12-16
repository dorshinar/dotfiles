#!/usr/bin/env node
// Keeps a node_modules folder right above pnpm's store, for workspaces installed with the
// global virtual store (enableGlobalVirtualStore). There a package's real path is in the
// store, outside the project, so a resolver walking up from it no longer passes the project's
// hoisted node_modules: tsc and bundlers then miss what packages import without declaring
// (@types/react for a component library, to-buffer for swagger-ui-react). Node itself is fine,
// pnpm hands it NODE_PATH. This folder puts those names back on the path, for every such
// workspace at once: one version per name, the last refreshed workspace wins, names only
// another workspace has are kept. Workspace packages are left out: they belong to one checkout.
// Usage: pnpm-hoist-fallback.mjs [workspace dir, default .]   (run after an install)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const workspace = fs.realpathSync(process.argv[2] ?? '.');
if (!fs.existsSync(path.join(workspace, 'pnpm-workspace.yaml'))) {
  console.error(`hoist-fallback: no pnpm-workspace.yaml in ${workspace}`);
  process.exit(1);
}
const store = execFileSync('pnpm', ['store', 'path'], {
  cwd: workspace,
  encoding: 'utf8',
}).trim();
const links = path.join(store, 'links') + path.sep;
const out = path.join(path.dirname(store), 'node_modules');

// name (with its scope) -> real path in the store
const found = new Map();
function scan(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('@') && entry.isDirectory()) {
      for (const scoped of fs.readdirSync(path.join(dir, entry.name), {
        withFileTypes: true,
      })) {
        if (scoped.isSymbolicLink())
          add(
            `${entry.name}/${scoped.name}`,
            path.join(dir, entry.name, scoped.name)
          );
      }
    } else if (entry.isSymbolicLink()) {
      add(entry.name, path.join(dir, entry.name));
    }
  }
}
function add(name, link) {
  if (found.has(name)) return;
  let real;
  try {
    real = fs.realpathSync(link);
  } catch {
    return; // a link whose package is gone from the store
  }
  if (real.startsWith(links)) found.set(name, real);
}

// The hidden hoisted folder first, as it is the nearer one in a project-local install.
scan(path.join(workspace, 'node_modules', '.pnpm', 'node_modules'));
scan(path.join(workspace, 'node_modules'));
if (found.size === 0) {
  console.log(
    `hoist-fallback: ${workspace} is not installed with the global virtual store, nothing to do`
  );
  process.exit(0);
}
const fresh = found.size;
scan(out);

const next = `${out}.new.${process.pid}`;
const old = `${out}.old.${process.pid}`;
fs.rmSync(next, { recursive: true, force: true });
for (const [name, real] of found) {
  fs.mkdirSync(path.dirname(path.join(next, name)), { recursive: true });
  fs.symlinkSync(real, path.join(next, name));
}
if (fs.existsSync(out)) fs.renameSync(out, old);
fs.renameSync(next, out);
fs.rmSync(old, { recursive: true, force: true });
console.log(
  `hoist-fallback: ${fresh} names from ${workspace}, ${found.size - fresh} kept, in ${out}`
);
