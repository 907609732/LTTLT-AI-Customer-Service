import { expect, it } from 'vitest'
import { desktopBuildChannel } from '../scripts/desktop-build-channel'

it.each(['refs/heads/trunk', 'refs/heads/feature', 'refs/pull/66/merge', 'refs/tags/main', ''])(
  '%s 仅生成测试版，显式传入 0 也不会变成正式版',
  (ref) => {
    expect(desktopBuildChannel(ref)).toBe('test')
    expect(desktopBuildChannel(ref, '0')).toBe('test')
  },
)
it('仅 main 可生成正式版，也支持显式测试构建', () => {
  expect(desktopBuildChannel('refs/heads/main')).toBe('stable')
  expect(desktopBuildChannel('refs/heads/main', '1')).toBe('test')
})

it.each(['refs/heads/Main', 'refs/heads/main/feature', 'main', 'refs/remotes/origin/main'])(
  'near-main reference %s cannot create stable output',
  (ref) => {
    expect(desktopBuildChannel(ref)).toBe('test')
  },
)
