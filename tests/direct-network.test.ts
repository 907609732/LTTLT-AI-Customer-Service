import { afterEach, expect, it, vi } from 'vitest'

const commandLine = vi.hoisted(() => ({
  appendSwitch: vi.fn(),
  getSwitchValue: vi.fn(() => 'ExistingFeature'),
}))
vi.mock('electron', () => ({ app: { commandLine } }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetModules()
  vi.clearAllMocks()
})

it('uses the modern Windows network detector without changing direct networking', async () => {
  vi.stubGlobal('process', {
    platform: 'win32',
    env: { HTTPS_PROXY: 'http://127.0.0.1:9999' },
  })
  await import('../electron/direct-network')
  expect(commandLine.appendSwitch).toHaveBeenCalledWith(
    'enable-features',
    'ExistingFeature,EnableGetNetworkConnectivityHintAPI',
  )
  expect(commandLine.appendSwitch).toHaveBeenCalledWith('no-proxy-server')
  expect(process.env.HTTPS_PROXY).toBeUndefined()
  expect(process.env.NO_PROXY).toBe('*')
})

it.each(['linux', 'darwin', 'freebsd'])(
  'does not enable a Windows detector on %s',
  async (platform) => {
    vi.stubGlobal('process', { platform, env: {} })
    await import('../electron/direct-network')
    expect(commandLine.appendSwitch).not.toHaveBeenCalledWith('enable-features', expect.anything())
  },
)
