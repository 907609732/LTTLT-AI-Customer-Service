import path from 'node:path'
import { app, BrowserWindow } from 'electron'

const run = process.argv[2]
app.setPath('userData', path.join(run, 'profile'))

// Exercise the production service with Chromium's offline audio graph so CI needs no speaker.
async function measure() {
  const sampleRate = 24000
  let rendered
  class MeasuredContext extends OfflineAudioContext {
    constructor() {
      super(1, sampleRate * 4, sampleRate)
    }
    async resume() {}
    async close() {}

    observeStart(source) {
      const start = source.start.bind(source)
      source.start = (...args) => {
        start(...args)
        // Let playAssistSound finish scheduling stop/automation and its ended listener first.
        queueMicrotask(() => {
          rendered = this.startRendering()
        })
      }
      return source
    }
    createBufferSource() {
      return this.observeStart(super.createBufferSource())
    }
    createOscillator() {
      return this.observeStart(super.createOscillator())
    }
  }
  window.AudioContext = MeasuredContext
  const results = []
  const signals = []
  for (const [kind, mode] of [
    ['handoff', 'voice'],
    ['handoff', 'effect'],
    ['ticket', 'voice'],
    ['aftersale', 'voice'],
  ]) {
    const peaks = []
    for (const volume of [0.2, 0.8]) {
      rendered = undefined
      await window.assistAudio.playAssistSound(volume, kind, mode)
      if (!rendered) throw Error('The audio service did not render: ' + kind)
      const samples = (await rendered).getChannelData(0)
      let peak = 0
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
      peaks.push(peak)
      if (volume === 0.8) {
        if (signals.some((other) => other.every((sample, i) => sample === samples[i]))) {
          throw Error('Duplicate alert waveform: ' + kind)
        }
        signals.push(samples.slice())
      }
    }
    if (!(peaks[0] > 0 && peaks[1] >= 2.8 * peaks[0])) throw Error('Volume check failed: ' + kind)
    results.push({ kind, mode, peaks })
  }
  return results
}

app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
    })
    await window.loadFile(path.join(run, 'index.html'))
    console.log(
      JSON.stringify(await window.webContents.executeJavaScript('(' + measure.toString() + ')()')),
    )
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
