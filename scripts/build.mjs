// Bundles src/cli.ts into one file, dist/landbump.js. The GitHub Action runs this
// committed file, so a release needs no npm install on the runner.
import { build } from 'esbuild';
import { chmodSync } from 'node:fs';

await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/landbump.js',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
});
try { chmodSync('dist/landbump.js', 0o755); } catch {}
console.log('built dist/landbump.js');
