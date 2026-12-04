import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { selectImpact } from './desktop-impact.mjs'

const icon = 'src/UI/icons/IconPushpin.vue'
const audio = 'src/UI/audio/handoff.wav'
const state = 'electron/handoff-alerts.ts'
const suite = (name) => 'tests/' + name + '.test.ts'

test('desktop impact on accumulated branch history', async (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'lingtu-impact-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 4 }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '--quiet')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  const write = (file, value) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
    writeFileSync(path.join(cwd, file), value)
  }
  const commit = (...files) => {
    for (const [file, value] of files) write(file, value)
    git('add', '-A')
    git('commit', '--quiet', '-m', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  const versions = (version, dep = '1') => [
    ['package.json', JSON.stringify({ name: 'fixture', version, dependencies: { demo: dep } })],
    [
      'package-lock.json',
      JSON.stringify({
        version,
        packages: { '': { version }, 'node_modules/demo': { version: dep } },
      }),
    ],
  ]
  const base = commit(
    ...versions('1.0.0'),
    [icon, 'original'],
    [audio, 'original'],
    [state, 'original'],
  )
  const choose = (baseline, current, release = false) =>
    selectImpact({ cwd, baseline, current, release })
  const icons = commit([icon, 'changed'])
  const sounds = commit([audio, 'beep'])
  const recovery = commit([state, 'clear resolved handoff'])
  const latest = commit([icon, 'another icon'])
  const bump = commit(...versions('1.0.1'))
  const unknown = commit(['unmapped.ts', 'value'])
  await t.test('仅换置顶图标', () => {
    const result = choose(base, icons)
    assert.equal(result.tier, 'targeted')
    assert.deepEqual(result.tests, [suite('assist-center'), suite('assist-model')])
    assert.deepEqual(result.related, [icon])
    assert.equal(result.desktop, false)
  })
  await t.test('局部声音资源需同时验保存、试听和桌面', () => {
    const result = choose(icons, sounds)
    assert.equal(result.tier, 'targeted')
    assert.ok(result.tests.includes(suite('assist-window')))
    assert.ok(result.tests.includes(suite('assist-center')))
    assert.equal(result.audio, true)
    assert.equal(result.desktop, true)
  })
  await t.test('同批先改会话恢复再换图标', () => {
    const result = choose(sounds, latest)
    assert.equal(result.tier, 'targeted')
    assert.ok(result.tests.includes(suite('handoff-alerts')))
    assert.ok(result.tests.includes(suite('handoff-times')))
    assert.ok(result.tests.includes(suite('assist-conversation')))
    assert.ok(result.tests.includes(suite('assist-center')))
    assert.equal(result.desktop, true)
    assert.deepEqual(choose(recovery, latest).tests, choose(base, icons).tests)
  })
  await t.test('仅同步项目版本', () => {
    const result = choose(latest, bump)
    assert.equal(result.tier, 'targeted')
    assert.deepEqual(result.tests, [suite('desktop-build-channel')])
    assert.equal(choose(sounds, bump).desktop, true)
  })
  await t.test('未知路径、缺失基线、不是祖先时走全量', () => {
    for (const [a, b] of [
      [bump, unknown],
      ['', icons],
      [unknown, latest],
      ['f'.repeat(40), latest],
    ])
      assert.equal(choose(a, b).tier, 'full')
  })
  await t.test('Release 即使仅换图标也走全量', () => {
    assert.equal(choose(base, icons, true).tier, 'full')
  })
  await t.test('实际依赖、IPC、CI 规则或测试变动触发全量', () => {
    let previous = unknown
    const upgrade = commit(...versions('1.0.2', '2'))
    assert.equal(choose(previous, upgrade).tier, 'full')
    previous = upgrade
    for (const file of [
      'src/shared/contracts/assist.ts',
      'electron/ipc.ts',
      '.github/workflows/lingtu-ai-desktop.yml',
      '.github/desktop-impact.mjs',
      'tests/unknown.test.ts',
    ]) {
      const next = commit([file, 'change'], [icon, file])
      assert.equal(choose(previous, next).tier, 'full')
      previous = next
    }
  })
  await t.test('修改局部组件和同行测试时取模块并集，相关输入只含源码', () => {
    const before = git('rev-parse', 'HEAD')
    const shops = 'src/modules/shops/components/ShopsListPanel.vue'
    const scheduler = 'src/modules/workbench/components/ScheduledTasksDialog.vue'
    const newHead = commit(
      [shops, 'ui'],
      [suite('shops-list'), 'ui regression'],
      [scheduler, 'dialog'],
      [suite('assist-center'), 'assist regression'],
    )
    const result = choose(before, newHead)
    assert.equal(result.tier, 'targeted')
    assert.deepEqual(result.related, [shops, scheduler])
    for (const test of ['shops-list', 'reception-scheduler-dialog', 'assist-center']) {
      assert.ok(result.tests.includes(suite(test)))
    }
    assert.ok(!result.tests.includes(suite('handoff-times')))
    assert.equal(result.audio, false)
  })
  await t.test('每条路径规则所选的模块回归都存在于项目源码', () => {
    const before = git('rev-parse', 'HEAD')
    const newHead = commit(
      [icon, 'check all suites'],
      [audio, 'check all suites'],
      [state, 'check all suites'],
      ['src/modules/shops/components/ShopsListPanel.vue', 'check all suites'],
      ['src/modules/shops/components/StoreSidebarCard.vue', 'check all suites'],
      ['src/modules/workbench/components/ScheduledTasksDialog.vue', 'check all suites'],
    )
    const result = choose(before, newHead)
    assert.equal(result.tier, 'targeted')
    for (const file of [...result.tests, suite('desktop-build-channel')]) {
      assert.ok(existsSync(new URL('../' + file, import.meta.url)), file)
    }
  })
  await t.test('删除旧资源和重命名按原路径保守回退', () => {
    const before = git('rev-parse', 'HEAD')
    git('mv', icon, 'src/UI/icons/Renamed.vue')
    assert.equal(choose(before, commit()).tier, 'full')
  })
})
