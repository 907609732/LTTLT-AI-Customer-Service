import { afterEach, expect, it } from 'vitest'
import {
  defaults,
  persistFilters,
  restoreFilters,
  shiftDay,
  windowBounds,
} from '../src/modules/quality/filters'
afterEach(() => localStorage.clear())
it('按自然日计算七天和自定义区间，覆盖两端完整日期', () => {
  const f = defaults()
  expect(windowBounds(f, '2026-12-02')).toEqual([
    new Date(2026, 10, 26).getTime(),
    new Date(2026, 11, 3).getTime(),
  ])
  expect(windowBounds({ ...f, days: -1, from: '2026-11-30', to: '2026-12-01' })).toEqual([
    new Date(2026, 10, 30).getTime(),
    new Date(2026, 11, 2).getTime(),
  ])
  expect(shiftDay('2024-03-01', -1)).toBe('2024-02-29')
})
it('按店保存查询，不混用筛选，损坏或超长区间回到默认值', () => {
  const f = { ...defaults(), buyer: '小林', state: 'saved' as const }
  persistFilters('a', f)
  expect(restoreFilters('a')).toEqual(f)
  expect(restoreFilters('b')).toEqual(defaults())
  persistFilters('a', { ...f, days: -1, from: '2020-01-01', to: '2020-04-01' })
  expect(restoreFilters('a')).toEqual(defaults())
  localStorage.setItem('lingtu:qc:filters:a', 'bad')
  expect(restoreFilters('a')).toEqual(defaults())
})
