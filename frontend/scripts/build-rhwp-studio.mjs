/**
 * Builds rhwp-studio, rhwp's own Hangul editor (the one IeumOffice embeds), into
 * public/rhwp-studio, where a Hangul tab's 편집 loads it in an iframe through
 * @rhwp/editor. rhwp publishes its engine (@rhwp/core) and that SDK on npm but
 * not the studio, and the SDK's default is the project's website: documents
 * would load a third party's page. So the studio is built here from the tag of
 * the engine the app already ships, against that engine (no Rust), as
 * IeumOffice does (apps/hwp/scripts/build-studio.mjs).
 *
 * The checkout is sparse (the repository carries gigabytes of samples) and
 * cached under node_modules/.cache; the build is skipped while the stamp holds.
 * Patches are exact-text replacements that stop the build when the text is
 * gone, so an rhwp upgrade can't drop one silently.
 */
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {build} from 'vite'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ENGINE = join(APP, 'node_modules', '@rhwp', 'core')
const VERSION = JSON.parse(readFileSync(join(ENGINE, 'package.json'), 'utf8')).version
const TAG = `v${VERSION}`
/** The commit each tag must be; a moved tag stops the build. */
const PINNED = {'v0.9.2': 'c5208776a4d6c53eb228ad240a5253f79934eb19'}
const REPO = 'https://github.com/edwardkim/rhwp.git'
const SPARSE = ['/LICENSE', '/THIRD_PARTY_LICENSES.md', '/rhwp-studio/index.html', '/rhwp-studio/src/', '/rhwp-studio/public/',
  '!/rhwp-studio/public/fonts', '!/rhwp-studio/public/samples', '/npm/hwpctrl-ocx/src/', '/npm/editor/', '/rhwp-shared/',
  '/assets/fonts/enclosed-pua-metrics.json', '/src/renderer/square_gradient.sksl']
const CACHE = join(APP, 'node_modules', '.cache', 'rhwp-studio', TAG)
const OUT = join(APP, 'public', 'rhwp-studio')
const STAMP = join(OUT, '.stamp')
const WASM_HELPER = join(APP, 'src', 'components', 'Viewer', 'rhwpWasm.ts')
const SELF = fileURLToPath(import.meta.url)

/** [file in the checkout, text, replacement] */
const PATCHES = [
  // The engine's bytes come from the page's Cache Storage, shared with the viewer (rhwpWasm.ts).
  ['rhwp-studio/src/core/wasm-bridge.ts', "import init, { HwpDocument, version } from '@wasm/rhwp.js';",
    "import init, { HwpDocument, version } from '@wasm/rhwp.js';\nimport agentboardEngineUrl from '@wasm/rhwp_bg.wasm?url';\nimport { wasmBytes as agentboardEngineBytes } from 'agentboard:rhwp-wasm';"],
  ['rhwp-studio/src/core/wasm-bridge.ts', 'const wasmModule = await init() as',
    'const wasmModule = await init({ module_or_path: await agentboardEngineBytes(agentboardEngineUrl) }) as'],
]

const git = (args, cwd) => execFileSync('git', args, {cwd, stdio: ['ignore', 'pipe', 'inherit']}).toString().trim()

function stamp() {
  const hash = createHash('sha256')
  hash.update(TAG)
  hash.update(readFileSync(SELF))
  hash.update(readFileSync(WASM_HELPER))
  hash.update(readFileSync(join(ENGINE, 'rhwp_bg.wasm')))
  return hash.digest('hex')
}

function fetchSource() {
  const pinned = PINNED[TAG]
  if (!pinned) throw new Error(`rhwp-studio: no pinned commit for ${TAG}; add it to PINNED after looking at the release`)
  if (existsSync(join(CACHE, '.git')) && git(['rev-parse', 'HEAD'], CACHE) === pinned) {
    git(['sparse-checkout', 'set', '--no-cone', ...SPARSE], CACHE)
    git(['checkout', '--quiet', '--', '.'], CACHE)   // undo anything left changed
    return
  }
  rmSync(CACHE, {recursive: true, force: true})
  mkdirSync(dirname(CACHE), {recursive: true})
  console.log(`rhwp-studio: fetching ${TAG}`)
  git(['clone', '--quiet', '--depth', '1', '--branch', TAG, '--filter=blob:none', '--no-checkout', REPO, CACHE], dirname(CACHE))
  git(['sparse-checkout', 'set', '--no-cone', ...SPARSE], CACHE)
  git(['checkout', '--quiet', TAG], CACHE)
  const head = git(['rev-parse', 'HEAD'], CACHE)
  if (head !== pinned) {
    rmSync(CACHE, {recursive: true, force: true})
    throw new Error(`rhwp-studio: ${TAG} is ${head}, expected ${pinned}`)
  }
}

const patches = {
  name: 'agentboard-rhwp-patches',
  enforce: 'pre',
  transform(code, id) {
    const file = id.split('?')[0].replaceAll('\\', '/')
    let out = code
    for (const [target, text, replacement] of PATCHES) {
      if (!file.endsWith('/' + target)) continue
      if (!out.includes(text)) throw new Error(`rhwp-studio ${TAG}: ${target} no longer has: ${text}`)
      out = out.replace(text, replacement)
    }
    return out === code ? null : out
  },
}

async function buildStudio() {
  const studio = join(CACHE, 'rhwp-studio')
  // rhwp-shared reaches the engine by its place in the repository (../../pkg/rhwp.js)
  const sharedEngine = {
    name: 'rhwp-shared-engine',
    resolveId(source, importer) {
      if (!importer || !/[\\/]rhwp-shared[\\/]/.test(importer)) return null
      const file = /^(?:\.\.\/)+pkg\/(.+)$/.exec(source)?.[1]
      return file ? join(ENGINE, file) : null
    },
  }
  await build({
    configFile: false,
    root: studio,
    base: './',
    logLevel: 'error',
    define: {
      __APP_VERSION__: JSON.stringify(VERSION),
      __RHWP_DISABLE_EXTERNAL_WEBFONTS__: 'true',   // no font CDN: nothing leaves for a third party
      __RHWP_HWPCTRL__: 'true',
      __RHWP_AI__: 'false',                          // its assistant would call a paid API from the page
    },
    resolve: {
      alias: {
        '@': join(studio, 'src'),
        '@wasm': ENGINE,
        '@rhwp/hwpctrl/studio-plugin': join(CACHE, 'npm', 'hwpctrl-ocx', 'src', 'studio-plugin.mjs'),
        'agentboard:rhwp-wasm': WASM_HELPER,
      },
    },
    // upstream's website build registers a service worker; this one doesn't
    plugins: [patches, sharedEngine],
    worker: {format: 'es', plugins: () => [sharedEngine]},
    build: {outDir: OUT, emptyOutDir: true, chunkSizeWarningLimit: 8192},
  })
  // public/ also carries an older engine glue the page never loads
  for (const stale of ['rhwp.js', 'rhwp.d.ts', 'rhwp_bg.wasm.d.ts']) rmSync(join(OUT, stale), {force: true})
  copyFileSync(join(CACHE, 'LICENSE'), join(OUT, 'LICENSE-rhwp.txt'))
  copyFileSync(join(CACHE, 'THIRD_PARTY_LICENSES.md'), join(OUT, 'THIRD-PARTY-LICENSES-rhwp.md'))
}

const value = stamp()
if (!process.argv.includes('--force') && existsSync(join(OUT, 'index.html')) && existsSync(STAMP) && readFileSync(STAMP, 'utf8') === value) {
  console.log(`rhwp-studio: ${TAG} is up to date`)
} else {
  fetchSource()
  await buildStudio()
  writeFileSync(STAMP, value)
  console.log(`rhwp-studio: built ${TAG}`)
}
