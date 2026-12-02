import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * 私有依赖定位。
 *
 * 千牛与京麦的接入组件（注入器、DLL、本机服务、边车 SDK）不进客户端仓库，
 * 只从私有依赖仓库 LTTLT-AI-Customer-Service-Private-Deps 取得，打包期由
 * `scripts/prepare-private-deps.mjs` 校验并暂存到 `resources/private-deps`。
 *
 * 查找顺序：显式环境变量 → 打包后的 resources 目录 → 工程旁的仓库副本。
 * 开发态 `process.resourcesPath` 指向 Electron 自带目录，那里不会有本仓库，
 * 因此会自然落到工程旁副本，不需要额外区分 dev/prod 分支。
 */
export function resolvePrivateDepsRoot(projectDir?: string): string | undefined {
  const explicit = process.env.LINGTU_PRIVATE_DEPS_DIR
  if (explicit && existsSync(explicit)) return explicit
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resources) {
    const packaged = path.join(resources, 'private-deps')
    if (existsSync(packaged)) return packaged
  }
  if (!projectDir) return undefined
  for (const name of ['AI客服软件依赖', 'LTTLT-AI-Customer-Service-Private-Deps']) {
    for (const base of [path.resolve(projectDir, '..'), path.resolve(projectDir, '..', '..')]) {
      const candidate = path.join(base, name)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

export interface QianniuDeps {
  sdkDir: string
  runtimeDir: string
}

/** 私有依赖里的千牛布局：`qianniu/qn.exe` + `qianniu/qnpy-service/` + `qianniu/sdk/`。 */
export function privateDepsQianniu(projectDir?: string): QianniuDeps | undefined {
  const root = resolvePrivateDepsRoot(projectDir)
  if (!root) return undefined
  const runtimeDir = path.join(root, 'qianniu')
  const sdkDir = path.join(runtimeDir, 'sdk')
  if (!existsSync(path.join(runtimeDir, 'qn.exe'))) return undefined
  if (!existsSync(path.join(sdkDir, 'src', 'sidecar.js'))) return undefined
  return { sdkDir, runtimeDir }
}

/** 私有依赖里的京麦组件目录（注入器 + DLL）。 */
export function privateDepsJingmai(projectDir?: string): string | undefined {
  const root = resolvePrivateDepsRoot(projectDir)
  if (!root) return undefined
  const componentDir = path.join(root, 'jingmai')
  if (!existsSync(path.join(componentDir, 'Inject.exe'))) return undefined
  if (!existsSync(path.join(componentDir, 'JmMsg.dll'))) return undefined
  return componentDir
}

/**
 * 注入器需要在自己目录下启动并写日志，安装目录（Program Files）通常不可写，
 * 因此从只读的 resources 复制到用户数据目录后再注入。同内容已存在时跳过复制。
 */
export function writableJingmaiComponentDir(componentDir: string, dataDir: string): string {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (!resources || !path.resolve(componentDir).startsWith(path.resolve(resources)))
    return componentDir
  const target = path.join(dataDir, 'jingmai-components')
  mkdirSync(target, { recursive: true })
  for (const name of ['Inject.exe', 'JmMsg.dll']) {
    const source = path.join(componentDir, name)
    const destination = path.join(target, name)
    if (!existsSync(source)) continue
    copyFileSync(source, destination)
  }
  return target
}

/** 按平台独立判断的加载项。缺少某个平台不影响其他平台与出包。 */
export const PLATFORM_ADDONS = [
  { id: 'qianniu', label: '千牛消息加载项' },
  { id: 'jingmai', label: '京麦消息加载项' },
] as const

export type PlatformAddonId = (typeof PLATFORM_ADDONS)[number]['id']

export interface PlatformAddonState {
  id: PlatformAddonId
  label: string
  /** 本次安装包是否包含该平台的完整组件。 */
  installed: boolean
}

interface AddonManifest {
  platforms?: Record<string, boolean>
}

/**
 * 读取本次安装包实际包含的加载项。
 *
 * 打包时 `prepare-private-deps.mjs` 按平台分组校验，只有整组组件齐全才写入
 * `platforms[<id>] = true`；这里只做读取，不重新推断文件是否存在——
 * 安装包记录是权威事实，避免"目录里残留半个组件"被当成已安装。
 */
export function readInstalledPlatformAddons(projectDir?: string): PlatformAddonState[] {
  const root = resolvePrivateDepsRoot(projectDir)
  let manifest: AddonManifest = {}
  if (root) {
    const file = path.join(root, 'manifest.json')
    if (existsSync(file)) {
      try {
        manifest = JSON.parse(readFileSync(file, 'utf8')) as AddonManifest
      } catch {
        manifest = {}
      }
    }
  }
  return PLATFORM_ADDONS.map((item) => ({
    id: item.id,
    label: item.label,
    installed: manifest.platforms?.[item.id] === true,
  }))
}
