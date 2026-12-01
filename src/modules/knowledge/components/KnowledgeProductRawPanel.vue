<script setup lang="ts">
import type { ProductRawItem, RawCoverage } from '@/shared/knowledge/product-raw-material'

/** 编辑弹窗内的商品原始资料：分组卡片只读展示，默认折叠；原始 JSON 另行折叠。 */
defineProps<{ items: ProductRawItem[]; loading?: boolean; error?: string }>()
const coverageText: Record<Exclude<RawCoverage, null>, string> = {
  captured: '已取得',
  empty: '明确为空',
  unavailable: '未取得',
}
const time = (value: number) => new Date(value).toLocaleString('zh-CN')
</script>
<template>
  <details class="kie-raw" data-testid="kie-raw">
    <summary class="kie-raw-summary">
      <span class="kie-raw-title">商品原始资料</span>
      <span class="kie-raw-meta">
        {{ loading ? '读取中…' : items.length ? `${items.length} 份平台资料` : '暂无平台资料' }}
      </span>
      <span class="kie-raw-hint">只读 · 点击展开</span>
    </summary>
    <p v-if="error" class="kie-raw-error" role="alert">{{ error }}</p>
    <p v-else-if="!loading && !items.length" class="kie-raw-empty">
      此商品还没有平台采集的原始资料。
    </p>
    <details
      v-for="(item, index) in items"
      :key="item.view.sourceId"
      class="kie-raw-version"
      :open="index === 0"
    >
      <summary>
        <b>{{ item.view.label || '平台资料' }}</b>
        <span class="kie-chip">v{{ item.view.revision }}</span>
        <span v-if="item.view.removed" class="kie-chip kie-chip--warn">已从新资料移除</span>
        <span v-if="item.view.detailStatus === 'partial'" class="kie-chip kie-chip--muted"
          >部分采集</span
        >
      </summary>
      <dl class="kie-raw-facts">
        <div>
          <dt>版本</dt>
          <dd>v{{ item.view.revision }}</dd>
        </div>
        <div>
          <dt>采集时间</dt>
          <dd>
            <template v-if="item.view.capturedAt">{{ time(item.view.capturedAt) }}</template>
            <span v-else class="kie-na">未采集</span>
          </dd>
        </div>
        <div>
          <dt>更新时间</dt>
          <dd>{{ time(item.view.updatedAt) }}</dd>
        </div>
        <div>
          <dt>来源店铺</dt>
          <dd>{{ item.origin }}</dd>
        </div>
        <div>
          <dt>原始文件</dt>
          <dd>{{ item.fileLabel }}</dd>
        </div>
      </dl>
      <p v-for="note in item.view.notes" :key="note" class="kie-raw-note">{{ note }}</p>
      <div class="kie-raw-groups">
        <details v-for="group in item.view.groups" :key="group.key" class="kie-raw-group" open>
          <summary>
            {{ group.title }}
            <small v-if="group.coverage" :class="`kie-cov kie-cov--${group.coverage}`">{{
              coverageText[group.coverage]
            }}</small>
          </summary>
          <p v-if="group.reason" class="kie-raw-note">{{ group.reason }}</p>
          <dl v-if="group.fields.length" class="kie-raw-fields">
            <div
              v-for="(field, fieldIndex) in group.fields"
              :key="`${field.label}-${fieldIndex}`"
              :class="{ multiline: field.multiline }"
            >
              <dt>{{ field.label }}</dt>
              <dd>
                <span v-if="field.value === null" class="kie-na">未采集</span>
                <span v-else-if="field.value === ''" class="kie-na">明确为空</span>
                <template v-else>{{ field.value }}</template>
              </dd>
            </div>
          </dl>
          <p v-else class="kie-raw-fields-empty">
            <span class="kie-na">{{ group.coverage === 'empty' ? '明确为空' : '未采集' }}</span>
          </p>
        </details>
      </div>
      <details class="kie-raw-json">
        <summary>查看原始 JSON</summary>
        <pre>{{ item.view.json }}</pre>
      </details>
    </details>
  </details>
</template>
<style scoped>
.kie-raw {
  flex: none;
  min-width: 0;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
}
.kie-raw summary {
  cursor: pointer;
  list-style: none;
}
.kie-raw summary::-webkit-details-marker {
  display: none;
}
.kie-raw summary::before {
  content: '▸';
  display: inline-block;
  width: 14px;
  color: #9ca3af;
  transition: transform 0.15s ease;
}
.kie-raw details[open] > summary::before,
.kie-raw[open] > summary::before {
  transform: rotate(90deg);
}
.kie-raw-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  align-items: center;
  padding: 12px 16px;
}
.kie-raw-title {
  font-size: 13.5px;
  font-weight: 600;
  color: #1f2937;
}
.kie-raw-meta {
  font-size: 12px;
  color: #2563eb;
}
.kie-raw-hint {
  margin-left: auto;
  font-size: 12px;
  color: #9ca3af;
}
.kie-raw-error,
.kie-raw-empty {
  margin: 0 16px 12px;
  font-size: 12.5px;
  color: #6b7280;
}
.kie-raw-error {
  color: #b91c1c;
}
.kie-raw-version {
  margin: 0 12px 12px;
  padding: 10px 12px;
  background: #f9fafb;
  border: 1px solid #eef0f3;
  border-radius: 10px;
}
.kie-raw-version > summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  font-size: 13px;
  color: #1f2937;
}
.kie-chip {
  padding: 0 6px;
  font-size: 11.5px;
  line-height: 20px;
  color: #2563eb;
  background: #eef4ff;
  border-radius: 5px;
}
.kie-chip--warn {
  color: #b45309;
  background: #fffbeb;
}
.kie-chip--muted {
  color: #6b7280;
  background: #f3f4f6;
}
.kie-raw-facts {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 6px 16px;
  margin: 10px 0 4px;
}
.kie-raw-facts div,
.kie-raw-fields div {
  display: flex;
  gap: 8px;
  min-width: 0;
  font-size: 12.5px;
  line-height: 1.6;
}
.kie-raw-facts dt,
.kie-raw-fields dt {
  flex: none;
  color: #6b7280;
}
.kie-raw-facts dt::after,
.kie-raw-fields dt::after {
  content: ':';
}
.kie-raw-facts dd,
.kie-raw-fields dd {
  min-width: 0;
  margin: 0;
  color: #1f2937;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.kie-raw-groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  align-items: start;
  gap: 8px;
  margin-top: 8px;
}
.kie-raw-group {
  min-width: 0;
  padding: 8px 12px;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}
.kie-raw-group > summary {
  font-size: 12.5px;
  font-weight: 600;
  color: #374151;
}
.kie-raw-fields {
  display: grid;
  gap: 2px;
  margin: 6px 0 0;
}
.kie-raw-fields-empty {
  margin: 6px 0 0;
}
.kie-cov {
  margin-left: 6px;
  padding: 0 5px;
  font-size: 11px;
  font-weight: 400;
  border-radius: 4px;
}
.kie-cov--captured {
  color: #15803d;
  background: #f0fdf4;
}
.kie-cov--empty,
.kie-cov--unavailable {
  color: #6b7280;
  background: #f3f4f6;
}
.kie-na {
  display: inline-block;
  padding: 0 6px;
  font-size: 11.5px;
  line-height: 20px;
  color: #9ca3af;
  background: #f3f4f6;
  border-radius: 4px;
}
.kie-raw-note {
  margin: 4px 0 0;
  font-size: 12px;
  color: #6b7280;
  overflow-wrap: anywhere;
}
.kie-raw-json {
  margin-top: 8px;
}
.kie-raw-json > summary {
  font-size: 12px;
  color: #6b7280;
}
.kie-raw-json pre {
  max-height: 240px;
  margin: 6px 0 0;
  padding: 8px 10px;
  overflow: auto;
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
}
</style>
