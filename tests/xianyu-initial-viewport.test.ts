import type { BrowserWindow, Rectangle, WebContentsView } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { withXianyuInitialViewport } from '../electron/xianyu/initial-viewport'

function viewFixture(visible: boolean, width = 0, height = 0) {
  let bounds = { x: 0, y: 0, width, height }
  return {
    getBounds: () => bounds,
    getVisible: () => visible,
    setBounds: vi.fn((next: Rectangle) => {
      bounds = next
    }),
  } as unknown as WebContentsView
}

function hostFixture(children: WebContentsView[], size = [1280, 800]) {
  const parent = {
    children,
    removeChildView: vi.fn((view: WebContentsView) => children.splice(children.indexOf(view), 1)),
    addChildView: vi.fn((view: WebContentsView, index: number) => children.splice(index, 0, view)),
  }
  const window = {
    contentView: parent,
    getContentSize: () => size,
    isDestroyed: () => false,
  } as unknown as BrowserWindow
  return { parent, window }
}

describe('hidden Xianyu IM initial viewport', () => {
  it.each([
    ['default', 728],
    ['onboarding-login', 584],
  ] as const)(
    'retains native order and uses the current %s content area once',
    (layout, height) => {
      const other = viewFixture(false)
      const cold = viewFixture(false)
      const foreground = viewFixture(true)
      const sized = viewFixture(false, 500, 300)
      const children = [other, cold, foreground, sized]
      const { parent, window } = hostFixture([...children])
      const entries = new Map([
        ['other', { store: { platform: 'pdd-web' }, view: other }],
        ['cold', { store: { platform: 'xianyu' }, view: cold }],
        ['front', { store: { platform: 'xianyu' }, view: foreground }],
        ['sized', { store: { platform: 'xianyu' }, view: sized }],
      ])
      const originalLayout = vi.fn()
      const update = withXianyuInitialViewport(
        originalLayout,
        () => window,
        () => layout,
      )
      update(entries)
      update(entries)
      expect(originalLayout).toHaveBeenCalledTimes(2)
      expect(originalLayout.mock.invocationCallOrder[0]).toBeLessThan(
        parent.removeChildView.mock.invocationCallOrder[0],
      )
      expect(parent.removeChildView.mock.calls).toEqual([[cold]])
      expect(vi.mocked(cold.setBounds).mock.calls).toEqual([
        [{ x: -980, y: 0, width: 980, height }],
      ])
      expect(parent.addChildView.mock.calls).toEqual([[cold, 1]])
      expect(parent.children).toEqual(children)
      for (const view of [other, foreground, sized]) expect(view.setBounds).not.toHaveBeenCalled()
    },
  )

  it('waits for a usable mounted window and allows the host to replace the initial size', () => {
    const view = viewFixture(false)
    const dimensions = [300, 70]
    const { parent, window } = hostFixture([], dimensions)
    const entries = new Map([['cold', { store: { platform: 'xianyu' }, view }]])
    const host: { current?: BrowserWindow } = {}
    const nativeBounds = { x: 300, y: 72, width: 720, height: 540 }
    let showing = false
    const update = withXianyuInitialViewport(
      () => {
        if (showing) view.setBounds(nativeBounds)
      },
      () => host.current,
      () => 'default',
    )
    update(entries)
    host.current = window
    update(entries)
    parent.children.push(view)
    update(entries)
    expect(view.setBounds).not.toHaveBeenCalled()
    dimensions.splice(0, 2, 900, 700)
    update(entries)
    expect(view.getBounds()).toEqual({ x: -600, y: 0, width: 600, height: 628 })
    showing = true
    update(entries)
    expect(view.getBounds()).toEqual(nativeBounds)
    expect(parent.removeChildView).toHaveBeenCalledTimes(1)
  })
})
