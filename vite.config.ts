import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'
import { readFileSync } from 'node:fs'
import { currentDesktopBuildChannel } from './scripts/desktop-build-channel'

const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string }

export default defineConfig({
  base: './',
  publicDir: 'src/UI/public',
  plugins: [vue()],
  define: {
    __APP_VERSION__: JSON.stringify(version),
    ...(!process.env.VITEST && {
      'import.meta.env.VITE_TEST_BUILD': JSON.stringify(
        currentDesktopBuildChannel() === 'test' ? '1' : '0',
      ),
    }),
  },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  build: { outDir: '.local/build/dist', assetsDir: 'assets' },
  test: {
    environment: 'jsdom',
    ...(process.env.LINGTU_CI_VITEST_REPORT
      ? {
          reporters: ['default', 'json'],
          outputFile: { json: process.env.LINGTU_CI_VITEST_REPORT },
        }
      : {}),
    // SQLite checkpoints and native image work share CPU and disk on hosted Windows runners.
    ...(process.env.GITHUB_ACTIONS === 'true' && process.platform === 'win32'
      ? { testTimeout: 30_000 }
      : {}),
    coverage: { reportsDirectory: '.local/artifacts/coverage' },
    include: ['tests/**/*.test.ts'],
    restoreMocks: true,
    maxWorkers: 2,
    minWorkers: 1,
  },
})
