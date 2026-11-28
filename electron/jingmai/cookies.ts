import { createDecipheriv } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { runSystemPowerShell } from '../jingmai-client'
import type { CdpConnection } from './workbench'

/**
 * 京麦工作台登录态桥。
 *
 * 京麦的咚咚 IM 是原生登录，pin/thor/flash 只存在主外壳 JMWorkStation 的 CEF Cookie
 * 库里（Chromium v10 + DPAPI）。这里把库复制出来解密，再通过 CDP 写入工作台内存上下文；
 * Cookie 值只在内存和临时文件里出现，不写日志、不返回给渲染层。
 */

export type JingmaiCookieName = 'pin' | 'thor' | 'flash' | 'light_key'
export const REQUIRED_COOKIE_NAMES: JingmaiCookieName[] = ['pin', 'thor', 'flash']
const ALL_COOKIE_NAMES: JingmaiCookieName[] = ['pin', 'thor', 'flash', 'light_key']

export interface JingmaiCookie {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  expires?: number
  sameSite?: 'None' | 'Lax' | 'Strict'
}

export interface JingmaiCookieSnapshot {
  cookies: JingmaiCookie[]
  names: string[]
  profiles: number
  error: string
  /** 定位/解密失败原因（只含 Cookie 名与错误类型，不含值）。 */
  errors: string[]
}

export interface JingmaiCookieBridgeResult {
  cookieMap: Record<string, string>
  names: string[]
  missing: string[]
  bridged: boolean
  profiles: number
  error: string
}

interface CookieRow {
  name: string
  value: string
  encrypted_value: Uint8Array | string | null
  host_key: string
  path: string
  expires_utc: string | number | bigint | null
  is_secure: number | bigint | null
  is_httponly: number | bigint | null
  samesite: number | bigint | null
}

const dpapiScript = `
  $ErrorActionPreference = 'Stop'
  Add-Type -AssemblyName System.Security
  $prefs = Get-Content -Raw -LiteralPath $env:LINGTU_JINGMAI_PREFS
  $json = $prefs | ConvertFrom-Json
  $key = [Convert]::FromBase64String([string]$json.os_crypt.encrypted_key)
  if ($key.Length -le 5) { throw 'invalid key' }
  $key = $key[5..($key.Length - 1)]
  $plain = [System.Security.Cryptography.ProtectedData]::Unprotect(
    $key, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  [IO.File]::WriteAllBytes($env:LINGTU_JINGMAI_KEYFILE, $plain)
  [Console]::Write('ok')
`

function defaultCookieRoot(): string {
  return path.join(process.env.LOCALAPPDATA || '', 'JDM')
}

async function exists(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

interface Profile {
  name: string
  prefs: string
  database: string
}

async function cookieProfiles(root: string): Promise<Profile[]> {
  const profiles: Profile[] = []
  const workstation = path.join(root, 'JMWorkStation')
  const candidates: { name: string; dir: string }[] = [
    { name: 'JMAccountCenter', dir: path.join(root, 'JMAccountCenter', '.cefcache') },
    { name: 'JMWorkStation', dir: path.join(workstation, '.cefcache') },
  ]
  const entries = await readdir(workstation, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    candidates.push({
      name: `JMWorkStation/${entry.name}`,
      dir: path.join(workstation, entry.name, '.cefcache'),
    })
  }
  for (const candidate of candidates) {
    const prefs = path.join(candidate.dir, 'LocalPrefs.json')
    const database = path.join(candidate.dir, 'Network', 'Cookies')
    if ((await exists(prefs)) && (await exists(database)))
      profiles.push({ name: candidate.name, prefs, database })
  }
  return profiles
}

async function copyDatabase(database: string, target: string): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await copyFile(database, target)
      for (const suffix of ['-wal', '-shm', '-journal']) {
        if (await exists(`${database}${suffix}`))
          await copyFile(`${database}${suffix}`, `${target}${suffix}`).catch(() => undefined)
      }
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(code ?? '') || attempt === 5) throw error
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
}

async function readMasterKey(prefs: string, directory: string): Promise<Buffer> {
  const keyFile = path.join(directory, 'cef-key.bin')
  try {
    const output = await runSystemPowerShell(dpapiScript, {
      ...process.env,
      LINGTU_JINGMAI_PREFS: prefs,
      LINGTU_JINGMAI_KEYFILE: keyFile,
    })
    if (output !== 'ok') throw new Error('DPAPI 主密钥提取失败')
    const key = Buffer.from(await readFile(keyFile))
    if (key.length !== 32) throw new Error('CEF 主密钥长度不正确')
    return key
  } finally {
    await rm(keyFile, { force: true })
  }
}

function decryptValue(row: CookieRow, key: Buffer): string {
  const raw = Buffer.from(row.encrypted_value ?? [])
  if (!raw.length) return row.value
  if (raw.subarray(0, 3).toString() !== 'v10') throw new Error(`${row.name} 使用了不支持的加密格式`)
  const nonce = raw.subarray(3, 15)
  const payload = raw.subarray(15)
  if (payload.length <= 16) throw new Error(`${row.name} 密文长度不正确`)
  const tag = payload.subarray(payload.length - 16)
  const data = payload.subarray(0, payload.length - 16)
  for (const aad of [Buffer.from(row.host_key), Buffer.alloc(0)]) {
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, nonce)
      if (aad.length) decipher.setAAD(aad)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
    } catch {
      /* 尝试下一种 AAD */
    }
  }
  throw new Error(`${row.name} 解密失败`)
}

function sameSiteOf(value: number | bigint | null): 'None' | 'Lax' | 'Strict' | undefined {
  return ['None', 'Lax', 'Strict'][Number(value ?? -1)] as 'None' | 'Lax' | 'Strict' | undefined
}

function expireSeconds(value: string | number | bigint | null): number | undefined {
  if (value === null || value === undefined) return undefined
  const raw = Number(value)
  if (!Number.isFinite(raw) || raw <= 0) return undefined
  return Math.max(0, Math.floor(raw / 1_000_000 - 11_644_473_600))
}

async function readProfile(
  profile: Profile,
  directory: string,
): Promise<{ cookies: JingmaiCookie[]; errors: string[] }> {
  const database = path.join(directory, 'Cookies')
  await copyDatabase(profile.database, database)
  const key = await readMasterKey(profile.prefs, directory)
  const db = new DatabaseSync(database)
  const errors: string[] = []
  try {
    const statement = db.prepare(
      `select name, value, encrypted_value, host_key, path, CAST(expires_utc AS TEXT) as expires_utc, is_secure, is_httponly, samesite
       from cookies where name in ('pin','thor','flash','light_key')`,
    )
    const rows = statement.all() as unknown as CookieRow[]
    const cookies = rows
      .filter((row) => /(^|\.)jd\.com$/i.test(row.host_key))
      .flatMap((row): JingmaiCookie[] => {
        try {
          const value = decryptValue(row, key)
          if (!value) return []
          return [
            {
              name: row.name,
              value,
              domain: row.host_key || '.jd.com',
              path: row.path || '/',
              secure: Number(row.is_secure ?? 0) === 1,
              httpOnly: Number(row.is_httponly ?? 0) === 1,
              ...(expireSeconds(row.expires_utc) !== undefined
                ? { expires: expireSeconds(row.expires_utc) }
                : {}),
              ...(sameSiteOf(row.samesite) ? { sameSite: sameSiteOf(row.samesite) } : {}),
            },
          ]
        } catch (error) {
          // 单个 Cookie 解密失败不能让整轮桥接失败；缺哪个由 missing 报告给用户。
          errors.push(
            `${row.name}@${row.host_key}: ${error instanceof Error ? error.message : String(error)}`,
          )
          return []
        }
      })
    return { cookies, errors }
  } finally {
    db.close()
  }
}

/** 从主外壳 CEF 库读取登录 Cookie；返回的名称/数量可展示，值不可。 */
export async function readJingmaiCookies(
  options: { root?: string } = {},
): Promise<JingmaiCookieSnapshot> {
  const root = options.root ?? defaultCookieRoot()
  const profiles: Profile[] = await cookieProfiles(root).catch((): Profile[] => [])
  if (!profiles.length)
    return {
      cookies: [],
      names: [],
      profiles: 0,
      error: '未找到京麦登录 Cookie 库，请先在京麦完成登录',
      errors: [],
    }
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingtu-jingmai-cookie-'))
  try {
    let best: JingmaiCookie[] = []
    const errors: string[] = []
    for (const [index, profile] of profiles.entries()) {
      try {
        const profileDir = path.join(directory, String(index))
        await mkdir(profileDir, { recursive: true })
        const result = await readProfile(profile, profileDir)
        errors.push(...result.errors.map((message) => `${profile.name}: ${message}`))
        if (result.cookies.length > best.length) best = result.cookies
        if (ALL_COOKIE_NAMES.every((name) => result.cookies.some((cookie) => cookie.name === name)))
          break
      } catch (error) {
        errors.push(`${profile.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const names = [...new Set(best.map((cookie) => cookie.name))]
    const error = REQUIRED_COOKIE_NAMES.every((name) => names.includes(name))
      ? ''
      : '京麦登录 Cookie 不完整，请重新登录京麦后刷新'
    return { cookies: best, names, profiles: profiles.length, error, errors }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

export async function pageCookies(cdp: CdpConnection): Promise<JingmaiCookie[]> {
  const result = await cdp.command<{ cookies?: JingmaiCookie[] }>('Network.getAllCookies', {})
  return (result.cookies ?? []).filter((cookie) => /(^|\.)jd\.com$/i.test(cookie.domain))
}

export async function injectJingmaiCookies(
  cdp: CdpConnection,
  cookies: JingmaiCookie[],
): Promise<{ injected: string[]; present: string[]; jdCookieCount: number }> {
  await cdp.command('Network.enable', {})
  const injected: string[] = []
  for (const cookie of cookies) {
    try {
      const result = await cdp.command<{ success?: boolean }>('Network.setCookie', {
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        ...(cookie.expires ? { expires: cookie.expires } : {}),
        ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
      })
      if (result.success !== false) injected.push(cookie.name)
    } catch {
      /* 单个 Cookie 失败由 present 复核 */
    }
  }
  const after = await pageCookies(cdp)
  return {
    injected,
    present: [...new Set(after.map((cookie) => cookie.name))],
    jdCookieCount: after.length,
  }
}

export function cookieMapOf(cookies: JingmaiCookie[]): Record<string, string> {
  const map: Record<string, string> = {}
  for (const cookie of cookies) if (cookie.name && cookie.value) map[cookie.name] = cookie.value
  return map
}

/**
 * 确保工作台页面拿到 pin/thor/flash：页面已有就复用；缺失时从 CEF 库桥接一次。
 * 不把值写进返回以外的任何结构，也不重复注入已有同名 Cookie。
 */
export async function ensureJingmaiWebCookies(
  cdp: CdpConnection,
  options: { required?: string[]; root?: string } = {},
): Promise<JingmaiCookieBridgeResult> {
  const required = options.required ?? REQUIRED_COOKIE_NAMES
  let cookies = await pageCookies(cdp)
  let bridged = false
  let profiles = 0
  let error = ''
  let names = [...new Set(cookies.map((cookie) => cookie.name))]
  let missing = required.filter((name) => !names.includes(name))
  if (missing.length) {
    const snapshot = await readJingmaiCookies({ root: options.root })
    profiles = snapshot.profiles
    if (snapshot.cookies.length) {
      await injectJingmaiCookies(cdp, snapshot.cookies)
      bridged = true
      cookies = await pageCookies(cdp)
      names = [...new Set(cookies.map((cookie) => cookie.name))]
      missing = required.filter((name) => !names.includes(name))
    }
    if (missing.length) error = snapshot.error || '京麦登录态不完整，请重新登录京麦'
  }
  return {
    cookieMap: cookieMapOf(cookies),
    names,
    missing,
    bridged,
    profiles,
    error,
  }
}
