<script setup lang="ts">
import type { PlatformProductDetail } from '@/shared/contracts/platform-product'

defineProps<{ detail: PlatformProductDetail }>()
const sections = [
  ['basic', '基本信息'],
  ['attributes', '商品属性'],
  ['description', '商品描述'],
  ['services', '服务与承诺'],
  ['shipping', '配送规则'],
] as const
const readStatus = { empty: '明确为空', unavailable: '未取得' } as const

function area(items: string[] | null | undefined) {
  return items == null ? '未采集' : items.length ? items.join('、') : '明确为空'
}

function textValue(value: string | null | undefined) {
  if (value == null) return '未采集'
  return value.trim() ? value : '明确为空'
}
</script>

<template>
  <div class="product-raw-metadata" aria-label="商品文字资料">
    <div class="metadata-layout">
      <section
        v-for="[key, label] in sections"
        :key="key"
        class="metadata-section"
        :class="{ 'metadata-section--wide': key !== 'basic' && key !== 'attributes' }"
      >
        <header class="metadata-heading">
          <h4>{{ label }}</h4>
          <span
            v-if="
              detail.collectionCoverage?.[key] &&
              detail.collectionCoverage[key].status !== 'captured'
            "
            class="metadata-status"
          >
            {{ readStatus[detail.collectionCoverage[key].status] }}
          </span>
        </header>
        <p v-if="detail.collectionCoverage?.[key]?.reason" class="metadata-reason">
          {{ detail.collectionCoverage[key].reason }}
        </p>
        <dl v-if="key === 'basic'" class="metadata-fields">
          <div>
            <dt>商品编号</dt>
            <dd class="metadata-product-id">{{ detail.productId }}</dd>
          </div>
          <div>
            <dt>商品标题</dt>
            <dd>{{ detail.title }}</dd>
          </div>
          <div>
            <dt>商品分类</dt>
            <dd>{{ detail.categoryPath?.join(' › ') || '未采集' }}</dd>
          </div>
          <div v-if="detail.merchantCode">
            <dt>商家编码</dt>
            <dd>{{ detail.merchantCode }}</dd>
          </div>
          <div v-if="detail.listingPrice">
            <dt>采集时的商品价格</dt>
            <dd>{{ detail.listingPrice }}</dd>
          </div>
        </dl>
        <template v-else-if="key === 'attributes' || key === 'services'">
          <dl
            v-if="(key === 'attributes' ? detail.attributes : detail.serviceCommitments)?.length"
            class="metadata-fields"
            :class="{ 'metadata-fields--columns': key === 'services' }"
          >
            <div
              v-for="(item, index) in key === 'attributes'
                ? detail.attributes
                : detail.serviceCommitments"
              :key="index"
            >
              <dt>{{ item.name }}</dt>
              <dd>{{ item.value }}</dd>
            </div>
          </dl>
          <p v-else-if="!detail.collectionCoverage?.[key]" class="metadata-reason">
            {{ key === 'attributes' ? '未采集属性条目' : '未采集服务与承诺' }}
          </p>
          <p
            v-else-if="detail.collectionCoverage[key].status === 'captured'"
            class="metadata-reason"
          >
            {{ key === 'attributes' ? '暂无属性条目' : '暂无服务与承诺条目' }}
          </p>
        </template>
        <p v-else-if="key === 'description'" class="metadata-description">
          {{
            detail.description ||
            (detail.collectionCoverage?.description.status === 'empty' ? '明确为空' : '未采集')
          }}
        </p>
        <dl v-else class="metadata-shipping">
          <div class="metadata-shipping-template">
            <dt>运费模板</dt>
            <dd>{{ textValue(detail.shipping?.templateName) }}</dd>
          </div>
          <div class="metadata-shipping-row">
            <dt>包邮配送区域</dt>
            <dd>{{ area(detail.shipping?.freeRegions) }}</dd>
          </div>
          <div class="metadata-shipping-row">
            <dt>买家付运费区域</dt>
            <dd>
              <ul v-if="detail.shipping?.paidRules?.length" class="metadata-paid-rules">
                <li v-for="(rule, index) in detail.shipping.paidRules" :key="index">
                  <strong>{{ area(rule.regions) }}</strong>
                  <p>{{ rule.ruleText }}</p>
                </li>
              </ul>
              <template v-else>
                {{ detail.shipping?.paidRules == null ? '未采集' : '明确为空' }}
              </template>
            </dd>
          </div>
          <div class="metadata-shipping-row">
            <dt>不配送区域</dt>
            <dd>{{ area(detail.shipping?.excludedRegions) }}</dd>
          </div>
        </dl>
      </section>
      <section v-if="detail.skus.length" class="metadata-section metadata-section--wide">
        <header class="metadata-heading"><h4>SKU 资料</h4></header>
        <dl class="metadata-fields metadata-fields--columns">
          <div v-for="(sku, index) in detail.skus" :key="sku.skuId || index">
            <dt>{{ sku.specs.map((spec) => spec.value).join(' / ') || sku.skuId || '规格' }}</dt>
            <dd class="metadata-sku-values">
              <span v-if="sku.skuId">SKU {{ sku.skuId }}</span>
              <span v-if="sku.merchantCode">商家编码 {{ sku.merchantCode }}</span>
              <span v-if="sku.barcode">条码 {{ sku.barcode }}</span>
              <span v-if="sku.price">采集价 {{ sku.price }}</span>
              <span v-if="sku.stock != null">采集库存 {{ sku.stock }}</span>
            </dd>
          </div>
        </dl>
      </section>
      <p v-if="detail.capturedAt" class="metadata-capture-time">
        采集时间
        <time :datetime="new Date(detail.capturedAt).toISOString()">
          {{ new Date(detail.capturedAt).toLocaleString('zh-CN') }}
        </time>
      </p>
    </div>
  </div>
</template>

<style scoped>
.product-raw-metadata {
  container-type: inline-size;
  min-width: 0;
  margin-block: 12px;
  color: var(--km-text, #273142);
  line-height: 1.6;
}

.metadata-layout {
  display: grid;
  gap: 12px;
}

@container (min-width: 49rem) {
  .metadata-layout {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.metadata-section {
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--km-border, #e1e6ee);
  border-radius: 12px;
  background: #fff;
}

.metadata-section--wide,
.metadata-capture-time {
  grid-column: 1 / -1;
}

.metadata-sku-values {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
}

.metadata-heading {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-bottom: 8px;
}

.metadata-heading h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}

.metadata-status {
  padding: 0 6px;
  border-radius: 4px;
  color: var(--km-muted, #526078);
  background: #f2f4f8;
  font-size: 12px;
}

.metadata-fields,
.metadata-shipping {
  display: grid;
  gap: 0 20px;
  margin: 0;
}

.metadata-fields--columns {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr));
}

.metadata-fields > div,
.metadata-shipping-template {
  display: grid;
  grid-template-columns: minmax(0, min(31%, 7em)) minmax(0, 1fr);
  gap: 6px 12px;
  align-items: baseline;
  min-width: 0;
  padding-block: 6px;
  border-top: 1px solid #f0f2f6;
}

.metadata-section dt,
.metadata-reason,
.metadata-capture-time {
  color: var(--km-muted, #526078);
}

.metadata-section dt,
.metadata-section dd,
.metadata-section p,
.metadata-paid-rules strong {
  overflow-wrap: anywhere;
}

.metadata-section dd,
.metadata-section p {
  margin: 0;
  white-space: pre-wrap;
}

.metadata-product-id {
  font-variant-numeric: tabular-nums;
}

.metadata-section .metadata-description {
  line-height: 1.75;
}

.metadata-shipping-row {
  display: grid;
  gap: 4px;
  padding-block: 8px;
  border-top: 1px solid #f0f2f6;
}

.metadata-paid-rules {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr));
  gap: 8px;
  padding: 0;
  margin: 2px 0 0;
  list-style: none;
}

.metadata-paid-rules li {
  min-width: 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: #f5f7fb;
}

.metadata-paid-rules strong {
  display: block;
  margin-bottom: 2px;
  font-weight: 600;
}

.metadata-reason,
.metadata-capture-time {
  font-size: 12px;
}

.metadata-capture-time {
  margin: 0 2px;
}
</style>
