import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'

const center = ['assist-center', 'assist-model']
const interaction = [...center, 'assist-window', 'assist-runtime']
const handoff = [
  ...interaction,
  'handoff-alerts',
  'handoff-times',
  'assist-conversation',
  'dashboard-panel',
  'ai-state-restore',
]

// Every fast-path entry must name owning tests even when Vite cannot follow the asset/IPC edge.
// Paths without an entry (including all shared contracts, migrations, CI and build scripts) are full.
const impactRules = [
  {
    label: '辅助中心外观',
    paths: [
      'src/UI/icons/IconPushpin.vue',
      'src/UI/images/assist-sound-icon.png',
      'src/modules/auxiliary/assist-center.css',
    ],
    tests: center,
  },
  {
    label: '辅助中心提醒和偏好',
    paths: [
      'src/UI/audio/handoff.wav',
      'src/modules/auxiliary/services/assist-sound.ts',
      'electron/assist-window.ts',
    ],
    tests: interaction,
    audio: true,
    desktop: true,
  },
  {
    label: '辅助中心会话交互',
    paths: [
      'src/modules/auxiliary/use-assist-center.ts',
      'src/modules/auxiliary/components/AiAssistCenterView.vue',
    ],
    tests: handoff,
    audio: true,
    desktop: true,
  },
  {
    label: '转人工状态和持久化',
    paths: [
      'electron/handoff-alerts.ts',
      'electron/handoff-times.ts',
      'electron/assist-conversation.ts',
      'src/modules/auxiliary/assist-model.ts',
    ],
    tests: handoff,
    desktop: true,
  },
  {
    label: '辅助中心店铺筛选',
    paths: ['src/modules/auxiliary/components/AssistStoreFilter.vue'],
    tests: center,
  },
  {
    label: '店铺管理列表',
    paths: ['src/modules/shops/components/ShopsListPanel.vue'],
    tests: ['shops-list', 'shop-manage-footer'],
  },
  {
    label: '店铺侧栏卡片',
    paths: ['src/modules/shops/components/StoreSidebarCard.vue'],
    tests: ['store-sidebar-card', 'main-sidebar'],
  },
  {
    label: '定时任务弹窗',
    paths: ['src/modules/workbench/components/ScheduledTasksDialog.vue'],
    tests: [
      'reception-scheduler-dialog',
      'reception-scheduler',
      'reception-scheduler-ipc',
      'reception-scheduler-storage',
    ],
  },
]

const testFile = (name) => 'tests/' + name + '.test.ts'
const ownedTests = new Map(
  [...new Set(['desktop-build-channel', ...impactRules.flatMap((rule) => rule.tests)])].map(
    (name) => [testFile(name), name],
  ),
)

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function ownVersions(cwd, sha) {
  const read = (path) => JSON.parse(git(cwd, 'show', sha + ':' + path))
  const manifest = read('package.json')
  const lock = read('package-lock.json')
  const version = manifest.version
  if (
    typeof version !== 'string' ||
    !version ||
    lock.version !== version ||
    lock.packages?.['']?.version !== version
  )
    throw Error('项目与锁文件根版本不一致')
  delete manifest.version
  delete lock.version
  delete lock.packages[''].version
  return { version, manifest, lock }
}

const full = (reason) => ({
  tier: 'full',
  reason,
  files: [],
  tests: [],
  related: [],
  desktop: true,
  audio: true,
})

export function selectImpact({ baseline, current, release, cwd = process.cwd() }) {
  if (release) return full('正式版始终完整验证')
  if (!/^[0-9a-f]{40}$/.test(baseline) || !/^[0-9a-f]{40}$/.test(current))
    return full('缺少可信的基线或当前提交 SHA')
  try {
    git(cwd, 'merge-base', '--is-ancestor', baseline, current)
  } catch {
    return full('基线不可读取或不是当前提交的祖先')
  }
  try {
    // Disabling rename detection exposes both sides. Removals cannot be linted or traced at HEAD.
    const paths = git(cwd, 'diff', '--no-renames', '--name-only', '-z', baseline, current, '--')
      .split('\0')
      .filter(Boolean)
    const unsafe = git(
      cwd,
      'diff',
      '--no-renames',
      '--diff-filter=DTUXB',
      '--name-only',
      '-z',
      baseline,
      current,
      '--',
    )
    if (unsafe) return full('含删除、重命名或类型变化的路径')
    const reasons = new Set()
    const suites = new Set()
    const related = []
    let desktop = false
    let audio = false
    const versionFiles = ['package.json', 'package-lock.json']
    if (paths.some((file) => versionFiles.includes(file))) {
      const before = ownVersions(cwd, baseline)
      const after = ownVersions(cwd, current)
      if (
        !versionFiles.every((file) => paths.includes(file)) ||
        before.version === after.version ||
        !isDeepStrictEqual(before.manifest, after.manifest) ||
        !isDeepStrictEqual(before.lock, after.lock)
      )
        return full('项目清单或锁文件包含自身版本以外的改动')
      reasons.add('项目自身版本同步')
      suites.add('desktop-build-channel')
    }
    for (const path of paths.filter((file) => !versionFiles.includes(file))) {
      const ownedTest = ownedTests.get(path)
      if (ownedTest) {
        reasons.add('已映射的模块回归测试')
        suites.add(ownedTest)
        continue
      }
      const rule = impactRules.find((item) => item.paths.includes(path))
      if (!rule) return full('未列入快速验证范围：' + path)
      reasons.add(rule.label)
      for (const suite of rule.tests) suites.add(suite)
      desktop ||= Boolean(rule.desktop)
      audio ||= Boolean(rule.audio)
      if (/\.(ts|vue)$/.test(path)) related.push(path)
    }
    if (!paths.length) {
      reasons.add('与已验收基线文件树相同')
      suites.add('desktop-build-channel')
    }
    return {
      tier: 'targeted',
      reason: [...reasons].join('、'),
      files: paths,
      tests: [...suites].sort().map(testFile),
      related,
      desktop,
      audio,
    }
  } catch {
    return full('无法可靠读取 Git 差异或版本清单')
  }
}
