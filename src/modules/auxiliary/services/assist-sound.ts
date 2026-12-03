import handoffVoice from '@/UI/audio/handoff.wav'

export type AlertSoundKind = 'handoff' | 'ticket' | 'aftersale'
export async function playAssistSound(
  volume: number,
  kind: AlertSoundKind,
  handoffSound: 'voice' | 'effect',
): Promise<void> {
  const level = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0
  if (level === 0) throw new Error('当前音量为零，请调高音量后试听')
  if (typeof AudioContext === 'undefined') throw new Error('当前环境不支持提示音')
  const context = new AudioContext({ latencyHint: 'playback' })
  try {
    await context.resume()
    if (kind === 'handoff' && handoffSound === 'voice') {
      const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
        const request = new XMLHttpRequest()
        request.open('GET', handoffVoice)
        request.responseType = 'arraybuffer'
        request.onload = () => resolve(request.response)
        request.onerror = () => reject(new Error('无法读取转人工提示音'))
        request.send()
      })
      const source = context.createBufferSource()
      source.buffer = await context.decodeAudioData(buffer)
      const gain = context.createGain()
      gain.gain.value = level
      source.connect(gain)
      gain.connect(context.destination)
      await new Promise<void>((resolve) => {
        source.onended = () => resolve()
        source.start()
      })
      return
    }
    const tone = context.createOscillator(),
      gain = context.createGain()
    const notes = { handoff: [740, 960], ticket: [523, 659, 784], aftersale: [880, 587, 440] }[kind]
    tone.type = kind === 'ticket' ? 'triangle' : 'sine'
    notes.forEach((frequency, i) =>
      tone.frequency.setValueAtTime(frequency, context.currentTime + i * 0.19),
    )
    gain.gain.setValueAtTime(level * 0.5, context.currentTime)
    gain.gain.setValueAtTime(level * 0.5, context.currentTime + 0.42)
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.65)
    tone.connect(gain)
    gain.connect(context.destination)
    tone.start()
    tone.stop(context.currentTime + 0.7)
    await new Promise<void>((resolve) => {
      tone.onended = () => resolve()
    })
  } finally {
    await context.close()
  }
}
