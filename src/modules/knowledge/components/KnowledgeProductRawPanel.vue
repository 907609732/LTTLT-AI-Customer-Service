<script setup lang="ts">
import { computed } from 'vue'
import type { ProductRawItem, RawCoverage } from '@/shared/knowledge/product-raw-material'

/** 编辑弹窗内的商品原始资料：分组卡片只读展示，默认折叠；原始 JSON 另行折叠。 */
const props = defineProps<{ items: ProductRawItem[]; loading?: boolean; error?: string }>()
const visibleItems = computed(() => props.items.filter((item) => !item.view.removed))
const coverageText: Record<Exclude<RawCoverage, 'captured' | null>, string> = {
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
        {{
          loading
            ? '读取中…'
            : visibleItems.length
              ? `${visibleItems.length} 份平台资料`
              : '暂无平台资料'
        }}
      </span>
    </summary>
    <p v-if="error" class="kie-raw-error" role="alert">{{ error }}</p>
    <p v-else-if="!loading && !visibleItems.length" class="kie-raw-empty">
      此商品还没有平台采集的原始资料。
    </p>
    <details
      v-for="(item, index) in visibleItems"
      :key="item.view.sourceId"
      class="kie-raw-source"
      :open="index === 0"
    >
      <summary>
        <b>{{ item.view.label || '平台资料' }}</b>
        <span v-if="item.view.detailStatus === 'partial'" class="kie-chip kie-chip--muted"
          >部分采集</span
        >
      </summary>
      <dl class="kie-raw-facts">
        <div>
          <dt>采集时间</dt>
          <dd>
            <template v-if="item.view.capturedAt">{{ time(item.view.capturedAt) }}</template>
            <span v-else class="kie-na">未采集</span>
          </dd>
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
        <section
          v-for="group in item.view.groups"
          :key="group.key"
          class="kie-raw-group"
          :class="{ 'kie-raw-group--wide': group.key !== 'basic' && group.key !== 'attributes' }"
        >
          <header class="kie-raw-heading">
            <h4>{{ group.title }}</h4>
            <small v-if="group.coverage && group.coverage !== 'captured'" class="kie-cov">
              {{ coverageText[group.coverage] }}
            </small>
          </header>
          <p v-if="group.reason" class="kie-raw-note">{{ group.reason }}</p>
          <dl v-if="group.fields.length" class="kie-raw-fields">
            <div
              v-for="(field, fieldIndex) in group.fields"
              :key="`${field.label}-${fieldIndex}`"
              :class="{
                multiline:
                  field.multiline || (group.key === 'shipping' && field.label !== '运费模板'),
              }"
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
        </section>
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
  container-type: inline-size;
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
.kie-raw-error,
.kie-raw-empty {
  margin: 0 16px 12px;
  font-size: 12.5px;
  color: #6b7280;
}
.kie-raw-error {
  color: #b91c1c;
}
.kie-raw-source {
  margin: 0 12px 12px;
  padding: 10px 12px;
  background: #f9fafb;
  border: 1px solid #eef0f3;
  border-radius: 10px;
}
.kie-raw-source > summary {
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
.kie-chip--muted {
  color: #6b7280;
  background: #f3f4f6;
}
.kie-raw-facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: 6px 16px;
  margin: 10px 0 4px;
}
.kie-raw-facts div,
.kie-raw-fields div {
  display: grid;
  grid-template-columns: minmax(0, min(33%, 7em)) minmax(0, 1fr);
  gap: 4px 8px;
  min-width: 0;
  font-size: 12.5px;
  line-height: 1.6;
}
.kie-raw-facts dt,
.kie-raw-fields dt {
  overflow-wrap: anywhere;
  color: #6b7280;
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
  gap: 10px;
  margin-top: 12px;
}

@container (min-width: 49rem) {
  .kie-raw-groups {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.kie-raw-group {
  min-width: 0;
  padding: 12px 14px;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}
.kie-raw-group--wide {
  grid-column: 1 / -1;
}
.kie-raw-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
  color: #374151;
}
.kie-raw-heading h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}
.kie-raw-fields {
  display: grid;
  margin: 6px 0 0;
}
.kie-raw-fields > div {
  padding-block: 6px;
  border-top: 1px solid #f0f2f6;
}
.kie-raw-fields .multiline {
  grid-template-columns: minmax(0, 1fr);
}
.kie-raw-fields-empty {
  margin: 6px 0 0;
}
.kie-cov {
  padding: 0 5px;
  font-size: 11px;
  font-weight: 400;
  border-radius: 4px;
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
