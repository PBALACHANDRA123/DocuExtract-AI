import {build} from 'esbuild';
import {mkdir, copyFile} from 'node:fs/promises';

await mkdir('dist/.openai', {recursive: true});
try {
  await copyFile('.openai/hosting.json', 'dist/.openai/hosting.json');
} catch {
  // The hosting binding only exists once the site has been created.
}
await build({
  entryPoints: ['hosting/worker.mjs'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  minify: true,
  outfile: 'dist/server/index.js',
  loader: {'.html': 'text', '.css': 'text', '.client': 'text'},
  legalComments: 'eof'
});
console.log('built dist/server/index.js');
