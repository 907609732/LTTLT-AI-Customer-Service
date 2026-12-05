import type { LogEntry } from '@/shared/contracts/review'

interface LogSession {
  key: string
  storeName: string
  buyerName: string
  rows: LogEntry[]
  lastAt: number
}

export function groupConversationLogs(rows: readonly LogEntry[]) {
  const sessions = new Map<string, LogSession>()
  for (const row of rows.slice().sort((a, b) => a.at - b.at)) {
    const key = JSON.stringify([row.storeId, row.uid])
    const session = sessions.get(key)
    if (session) {
      session.rows.push(row)
      session.lastAt = row.at
      session.storeName = row.storeName || session.storeName
      session.buyerName = row.buyerName || session.buyerName
    } else {
      sessions.set(key, {
        key,
        storeName: row.storeName || (row.storeId ? row.storeId : '应用'),
        buyerName: row.buyerName || row.uid || '运行事件',
        rows: [row],
        lastAt: row.at,
      })
    }
  }
  return [...sessions.values()].sort((a, b) => b.lastAt - a.lastAt)
}

export function serializeLogRows(rows: readonly LogEntry[]) {
  if (!rows.length) return ''
  return (
    rows
      .map((row) =>
        JSON.stringify({
          id: row.id,
          timestamp: new Date(row.at).toJSON(),
          storeId: row.storeId,
          storeName: row.storeName,
          buyerId: row.uid,
          buyerName: row.buyerName,
          kind: row.kind,
          text: row.text,
          ai: row.ai ?? null,
          traceId: row.traceId ?? row.ai?.traceId,
        }),
      )
      .join('\n') + '\n'
  )
}
