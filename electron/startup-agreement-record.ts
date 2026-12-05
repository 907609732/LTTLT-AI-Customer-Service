import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startupAgreementVersion } from '../src/shared/contracts/startup-agreement'

export function hasAcceptedStartupAgreement(userData: string): boolean {
  try {
    const record = JSON.parse(readFileSync(join(userData, 'startup-agreement.json'), 'utf8'))
    return (
      record?.version === startupAgreementVersion &&
      typeof record.acceptedAt === 'string' &&
      Number.isFinite(Date.parse(record.acceptedAt))
    )
  } catch {
    return false
  }
}

export function saveStartupAgreement(userData: string): void {
  const target = join(userData, 'startup-agreement.json')
  const temporary = target + '.tmp'
  try {
    writeFileSync(
      temporary,
      JSON.stringify({ version: startupAgreementVersion, acceptedAt: new Date().toISOString() }),
      { mode: 0o600 },
    )
    renameSync(temporary, target)
  } finally {
    rmSync(temporary, { force: true })
  }
}
