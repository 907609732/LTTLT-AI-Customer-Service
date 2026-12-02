import type { BrowserWindow, WebContentsView } from 'electron'

export type PlatformViewLayout = (
  entries: ReadonlyMap<string, { store: { platform: string }; view: WebContentsView | null }>,
) => void

export function withXianyuInitialViewport(
  layoutViews: PlatformViewLayout,
  getWindow: () => BrowserWindow | undefined,
  getLayout: () => 'default' | 'onboarding-login',
): PlatformViewLayout {
  return (entries) => {
    layoutViews(entries)
    for (const { store, view } of entries.values()) {
      if (store.platform !== 'xianyu' || !view || view.getVisible()) continue
      const current = view.getBounds()
      if (current.width > 0 && current.height > 0) continue

      const window = getWindow()
      if (!window || window.isDestroyed()) continue
      const [windowWidth, windowHeight] = window.getContentSize()
      // 与 platform-host.cjs 共用同一布局口径，分别扣除侧栏和当前顶部区域。
      const width = windowWidth - 300
      const height = windowHeight - (getLayout() === 'onboarding-login' ? 216 : 72)
      const parent = window.contentView
      const index = parent.children.indexOf(view)
      if (width <= 0 || height <= 0 || index < 0) continue

      // Chromium 首次以零尺寸挂载后，在隐藏状态直接设尺寸不会更新渲染视口。
      // 先在父窗口外设好尺寸，再按原顺序挂回，整个过程保留隐藏状态。
      parent.removeChildView(view)
      try {
        view.setBounds({ x: -width, y: 0, width, height })
      } finally {
        parent.addChildView(view, index)
      }
    }
  }
}
