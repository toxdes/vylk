// Release asset build, run by build.py: minifies the static tree and replaces each text
// asset with Brotli and gzip copies. The shell (index.html) stays plain because the server
// fills in its placeholders at startup.
// Usage: bun frontend/build-assets.js <static dir> <scss entry> <output dir>
import {cpSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {brotliCompressSync, constants, gzipSync} from 'node:zlib';
import * as sass from 'sass';
import {minify as minifyJS} from 'terser';
import {minify as minifyHTML} from 'html-minifier-terser';

const [source, stylesEntry, output] = process.argv.slice(2);
if (!source || !stylesEntry || !output) {
  console.error('usage: build-assets.js <static dir> <scss entry> <output dir>');
  process.exit(2);
}

const SHELL = 'index.html';
const COMPRESSIBLE = /\.(js|css|json|svg|txt|ico|webmanifest)$/;

function files(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

rmSync(output, {recursive: true, force: true});
cpSync(source, output, {recursive: true, filter: (path) => !path.endsWith('.test.js')});

// CSS: compiled straight from the Sass source in compressed style.
writeFileSync(join(output, 'style.css'), sass.compile(stylesEntry, {style: 'compressed'}).css);

// JS: local names are renamed; top-level and property names are kept, because scripts
// share code only through window properties. Vendor files ship already minified.
for (const path of files(output)) {
  const name = relative(output, path);
  if (!name.endsWith('.js') || name.startsWith('vendor/')) continue;
  const code = readFileSync(path, 'utf8');
  const result = await minifyJS(code, {
    module: /^\s*(import|export)\s/m.test(code),
    ecma: 2022,
    compress: {passes: 2},
    mangle: {toplevel: false},
    format: {comments: false},
  });
  writeFileSync(path, result.code);
}

// HTML: whitespace and comments only. Attribute quotes stay: the service worker reads the
// revision from a quoted meta attribute, and selectors match attributes like type="text".
const shellPath = join(output, SHELL);
writeFileSync(
  shellPath,
  await minifyHTML(readFileSync(shellPath, 'utf8'), {
    collapseWhitespace: true,
    removeComments: true,
    keepClosingSlash: true,
  }),
);

// Compression: each text asset ships as .br and .gz only; the server decompresses the gzip
// copy for the rare client that accepts neither. gzip's header carries no timestamp, so
// identical input builds identical bytes.
let plainBytes = 0;
let brotliBytes = 0;
for (const path of files(output)) {
  const name = relative(output, path);
  if (name === SHELL || !COMPRESSIBLE.test(name)) continue;
  const data = readFileSync(path);
  const brotli = brotliCompressSync(data, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
      [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
    },
  });
  writeFileSync(`${path}.br`, brotli);
  writeFileSync(`${path}.gz`, gzipSync(data, {level: 9}));
  rmSync(path);
  plainBytes += data.length;
  brotliBytes += brotli.length;
}
console.log(
  `assets: ${(plainBytes / 1024).toFixed(0)} KB minified, ${(brotliBytes / 1024).toFixed(0)} KB brotli`,
);
