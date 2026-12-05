import { build } from 'esbuild'
import { desktopBuildOptions, developerPreloadOptions } from './electron-build-options.mjs'

await build(desktopBuildOptions())
await build(developerPreloadOptions())
