import fs from 'node:fs'
import path from 'node:path'

const standardOutdir = '.local/build/dist-electron'

// Preload 以单个 CJS 文件输出，sandbox 中无需读取其他本地模块。
export function desktopBuildOptions({ includeSmoke = true, outdir = standardOutdir } = {}) {
  const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version
  return {
    entryPoints: {
      main: 'electron/main.ts',
      preload: 'electron/preload.ts',
      ...(includeSmoke ? { smoke: 'electron/smoke.ts' } : {}),
      'lingtu-mcp': 'electron/agent/mcp-server.ts',
      'lingtu-cli': 'electron/agent/cli.ts',
    },
    outdir,
    outExtension: { '.js': '.cjs' },
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: [
      'electron',
      'pdfjs-dist',
      'mammoth',
      'read-excel-file',
      '@napi-rs/canvas',
      'node-pty',
    ],
    sourcemap: true,
    minifySyntax: true,
    define: { __APP_VERSION__: JSON.stringify(version), __SOURCE_DEVELOPER_PRELOAD__: 'false' },
  }
}

// Source-only entry: electron-builder's exact file whitelist excludes this preload.
export function developerPreloadOptions(outdir = standardOutdir) {
  return {
    entryPoints: ['electron/preload.ts'],
    outfile: path.join(outdir, 'developer-preload.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['electron'],
    sourcemap: true,
    define: { __SOURCE_DEVELOPER_PRELOAD__: 'true' },
  }
}
