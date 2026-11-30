import path from 'node:path'

// Installed and isolated verification bundles sit directly below their resource root.
// A normal source build adds .local/build between the bundle and checkout root.
const bundleParent = typeof __dirname === 'string' ? path.dirname(__dirname) : process.cwd()
const localDirectory = path.dirname(bundleParent)
export const bundledProjectRoot =
  path.basename(bundleParent) === 'build' && path.basename(localDirectory) === '.local'
    ? path.dirname(localDirectory)
    : bundleParent
