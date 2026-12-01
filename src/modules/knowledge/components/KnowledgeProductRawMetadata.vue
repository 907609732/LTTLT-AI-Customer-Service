<script setup lang="ts">
import type { PlatformProductDetail } from '@/shared/contracts/platform-product'
const props = defineProps<{ detail: PlatformProductDetail }>()
const sections = [
  ['basic', '基本信息'],
  ['attributes', '商品属性'],
  ['description', '商品描述'],
  ['services', '服务与承诺'],
  ['shipping', '配送规则'],
] as const
function state(key: (typeof sections)[number][0]) {
  const value = props.detail.collectionCoverage?.[key]
  return value
    ? { captured: '已取得', empty: '明确为空', unavailable: '未取得' }[value.status]
    : '未采集'
}
function area(items: string[] | null | undefined) {
  return items == null ? '未采集' : items.length ? items.join('、') : '明确为空'
}
</script>
<template>
  <div class="product-raw-metadata" aria-label="商品文字资料">
    <section v-for="[key, label] in sections" :key="key">
      <h4>
        {{ label }} <small>{{ state(key) }}</small>
      </h4>
      <p v-if="detail.collectionCoverage?.[key].reason" class="metadata-reason">
        {{ detail.collectionCoverage[key].reason }}
      </p>
      <dl v-if="key === 'basic'">
        <dt>商品编号</dt>
        <dd>{{ detail.productId }}</dd>
        <dt>商品标题</dt>
        <dd>{{ detail.title }}</dd>
        <dt>商品分类</dt>
        <dd>{{ detail.categoryPath?.join(' > ') || '未采集' }}</dd>
      </dl>
      <dl v-else-if="key === 'attributes'">
        <template v-for="item in detail.attributes" :key="item.name"
          ><dt>{{ item.name }}</dt>
          <dd>{{ item.value }}</dd></template
        >
        <dd v-if="!detail.attributes.length">
          {{
            detail.collectionCoverage?.attributes.status === 'empty'
              ? '明确无属性'
              : '未采集属性条目'
          }}
        </dd>
      </dl>
      <p v-else-if="key === 'description'">
        {{
          detail.description ||
          (detail.collectionCoverage?.description.status === 'empty' ? '明确为空' : '未采集')
        }}
      </p>
      <dl v-else-if="key === 'services'">
        <template v-for="item in detail.serviceCommitments ?? []" :key="item.name"
          ><dt>{{ item.name }}</dt>
          <dd>{{ item.value }}</dd></template
        >
        <dd v-if="!detail.serviceCommitments?.length">未采集服务与承诺</dd>
      </dl>
      <dl v-else>
        <dt>运费模板</dt>
        <dd>{{ detail.shipping?.templateName ?? '未采集' }}</dd>
        <dt>包邮配送区域</dt>
        <dd>{{ area(detail.shipping?.freeRegions) }}</dd>
        <dt>买家付运费区域</dt>
        <dd>
          <template v-if="detail.shipping?.paidRules?.length"
            ><div v-for="(rule, index) in detail.shipping.paidRules" :key="index">
              <strong>{{ rule.regions.join('、') }}</strong>
              <p>{{ rule.ruleText }}</p>
            </div></template
          ><template v-else>{{
            detail.shipping?.paidRules == null ? '未采集' : '明确为空'
          }}</template>
        </dd>
        <dt>不配送区域</dt>
        <dd>{{ area(detail.shipping?.excludedRegions) }}</dd>
      </dl>
    </section>
    <p class="metadata-reason">
      采集时间：{{ new Date(detail.capturedAt).toLocaleString('zh-CN') }} · 原料尚不代表已审核知识
    </p>
  </div>
</template>
<style scoped>
.product-raw-metadata section {
  margin: 12px 0;
  border: 1px solid #dce5ff;
  border-radius: 8px;
  padding: 12px;
}
h4 {
  margin: 0 0 8px;
}
small {
  color: #526078;
  font-size: 12px;
  font-weight: 400;
}
dl {
  display: grid;
  grid-template-columns: minmax(95px, 150px) 1fr;
  gap: 8px 12px;
  margin: 0;
}
dt {
  color: #526078;
}
dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}
p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 6px 0;
}
.metadata-reason {
  color: #526078;
  font-size: 12px;
}
</style>
