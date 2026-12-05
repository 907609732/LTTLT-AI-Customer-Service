import { ipcMain, type BrowserWindow } from 'electron'
import {
  startupAgreementChannel,
  startupAgreementRoute,
  startupAgreementVersion,
} from '../src/shared/contracts/startup-agreement'
import { saveStartupAgreement } from './startup-agreement-record'
import { isTrustedRenderer, loadRenderer } from './windows'

export async function waitForStartupAgreement(
  window: BrowserWindow,
  userData: string,
): Promise<boolean> {
  let accepted = false
  let finish: (value: boolean) => void = () => {}
  const decision = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  const closed = () => finish(false)
  window.once('closed', closed)
  ipcMain.handle(startupAgreementChannel, (event, version: unknown, accept: unknown) => {
    const frame = event.senderFrame
    if (
      accepted ||
      typeof accept !== 'boolean' ||
      version !== startupAgreementVersion ||
      event.sender !== window.webContents ||
      !frame ||
      frame !== window.webContents.mainFrame ||
      !isTrustedRenderer(frame.url) ||
      new URL(frame.url).hash !== '#' + startupAgreementRoute
    )
      throw new Error('无法确认当前协议，请重新打开软件')
    if (!accept) {
      window.close()
      return
    }
    saveStartupAgreement(userData)
    accepted = true
    finish(true)
  })
  try {
    await loadRenderer(window, startupAgreementRoute)
    return await decision
  } catch (error) {
    if (window.isDestroyed()) return false
    throw error
  } finally {
    ipcMain.removeHandler(startupAgreementChannel)
    window.removeListener('closed', closed)
  }
}
