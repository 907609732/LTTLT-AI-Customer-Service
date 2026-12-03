<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import {
  LearningRateLimitWait,
  KnowledgeThumbnail,
  KnowledgeCatalogTable,
} from '@/modules/knowledge'
import {
  knowledgeCollectionDiagnosticsSchema,
  knowledgeCollectionResultsSchema,
} from '@/shared/contracts/knowledge-pipeline'
import { useRouter } from 'vue-router'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useShopSetupStore } from '../setup-store'
const setup = useShopSetupStore(),
  runtime = useRuntimeStore(),
  router = useRouter()
const steps = [
  '登录',
  '导入商品与学习',
  '客服风格',
  '物流与发货',
  '接待设置',
  '售后政策',
  '确认信息',
  '完成',
]
const showing = computed(() => Boolean(setup.onboardingPhase && !setup.returnAvailable))
const importing = computed(() => setup.onboarding)
const learningMaterial = computed(() => {
  const job = importing.value.job
  const data = job?.checkpoint.learningMaterial
  if (job?.kind !== 'learn' || job.status !== 'running' || !data || typeof data !== 'object')
    return null
  const field = (key: string) => {
    const value = (data as Record<string, unknown>)[key]
    return typeof value === 'string' ? value : ''
  }
  return {
    product: field('product'),
    id: field('productId'),
    label: field('label'),
    excerpt: field('excerpt'),
    image: 'image' in data && data.image === true,
  }
})
const collectionDetails = computed(() => {
  const job = importing.value.job
  if (job?.kind !== 'collect') return null
  const results = knowledgeCollectionResultsSchema.safeParse(job.checkpoint.results)
  const logs = knowledgeCollectionDiagnosticsSchema.safeParse(job.checkpoint.diagnostics)
  const entries = logs.success ? logs.data : []
  const rows = results.success ? [...results.data].reverse() : []
  const reading = job.checkpoint.readingProduct
  let id = '',
    title = ''
  if (job.status === 'running') {
    if (
      reading &&
      typeof reading === 'object' &&
      'id' in reading &&
      typeof reading.id === 'string'
    ) {
      id = reading.id
      if ('title' in reading && typeof reading.title === 'string') title = reading.title
    } else if (reading === undefined) {
      const start = [...entries].reverse().find((entry) => entry.step === '采集商品')
      const previous = start?.message.match(/^开始读取商品 (.+)$/)?.[1]
      if (previous && !rows.some((row) => row.productId === previous)) id = previous
      title = importing.value.catalog?.items.find((item) => item.productId === id)?.title ?? ''
    }
  }
  const step = entries.at(-1)?.step
  return { rows, id, title, step: step === '采集商品' ? '读取商品详情' : step }
})
const echoTurns = ref([0, 0, 0])
watch(
  () => importing.value.jobId,
  () => {
    echoTurns.value = [0, 0, 0]
  },
)
const jobEchoTitles = computed(() => {
  const selected = new Set(importing.value.selected)
  const titles = [
    collectionDetails.value?.title,
    learningMaterial.value?.product,
    ...(importing.value.catalog?.items
      .filter((item) => selected.has(item.productId))
      .map((item) => item.title) ?? []),
    ...(collectionDetails.value?.rows.map((row) => row.title) ?? []),
    ...(importing.value.readProgress?.titles ?? []),
  ]
  const unique = [...new Set(titles.filter((title): title is string => Boolean(title?.trim())))]
  return unique
})
const simulationStore = computed(() => setup.shop?.platform === 'sim-local')
const viewOnlyCatalog = computed(() => !importing.value.canCollect)
const supportsCatalog = computed(
  () => setup.shop?.platform === 'pdd-web' || setup.shop?.platform === 'xianyu',
)
const catalogStage = computed(
  () => supportsCatalog.value && !importing.value.jobId && !importing.value.submissionUnknown,
)
const readyToLearn = computed(() => {
  const { imported, job } = importing.value
  return imported && job?.status === 'succeeded' && job.kind !== 'learn'
})
const readPercent = computed(() => {
  const progress = importing.value.readProgress
  if (!importing.value.busy) return null
  if (!progress?.total) return null
  return Math.min(100, Math.floor((progress.count * 100) / progress.total))
})
const search = ref('')
const page = ref(1)
const pageSize = 30
const matches = computed(() => {
  const term = search.value.trim().toLowerCase()
  return (
    importing.value.catalog?.items.filter(
      (item) =>
        !term ||
        [item.title, item.productId, item.merchantCode].some((value) =>
          value?.toLowerCase().includes(term),
        ),
    ) ?? []
  )
})
const pageCount = computed(() => Math.max(1, Math.ceil(matches.value.length / pageSize)))
const visibleCatalog = computed(() => {
  const catalog = importing.value.catalog
  const start = (page.value - 1) * pageSize
  return catalog && { ...catalog, items: matches.value.slice(start, start + pageSize) }
})
watch(
  () => importing.value.catalog,
  () => {
    search.value = ''
    page.value = 1
  },
)
watch(search, () => {
  page.value = 1
})
let timer: ReturnType<typeof setTimeout> | undefined
let generation = 0
watch(
  () =>
    [
      setup.onboarding.jobId,
      setup.storeId,
      setup.onboarding.activeJob,
      setup.onboarding.error,
    ] as const,
  () => {
    const owner = ++generation
    clearTimeout(timer)
    async function poll() {
      if (owner !== generation || !importing.value.activeJob) return
      await importing.value.refreshJob()
      if (owner === generation && importing.value.activeJob && !importing.value.error)
        timer = setTimeout(() => void poll(), 2000)
    }
    if (setup.onboarding.jobId && setup.onboarding.activeJob && !setup.onboarding.error) void poll()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  generation++
  clearTimeout(timer)
})
async function leave() {
  if (importing.value.busy || setup.pending || setup.saving) return
  if (importing.value.activeJob) {
    try {
      await ElMessageBox.confirm('当前任务将继续在后台执行，可从知识库查看。', '退出引导', {
        confirmButtonText: '后台执行并退出',
        cancelButtonText: '留在引导',
        customClass: 'onboarding-exit-box',
      })
    } catch {
      return
    }
  }
  setup.dismiss()
}
async function finish() {
  setup.finish()
  runtime.platformStoreId = ''
  await router.push('/')
}
</script>
<template>
  <section
    v-if="showing && !(setup.onboardingPhase === 'settings' && setup.step === 0)"
    class="new-store-header"
    aria-label="新店铺引导"
  >
    <div class="new-store-title">
      <strong
        >{{ setup.shop?.storeName || '添加店铺' }}
        <small>{{ setup.onboardingImportNote }}</small></strong
      ><button
        v-if="
          !(
            setup.onboardingPhase === 'import' &&
            catalogStage &&
            !importing.catalog &&
            !importing.error
          )
        "
        :disabled="setup.pending || importing.busy || setup.saving"
        @click="leave"
      >
        稍后继续
      </button>
    </div>
    <ol class="new-store-steps">
      <li
        v-for="(label, index) in steps"
        :key="label"
        :class="{ current: setup.onboardingIndex === index, done: setup.onboardingIndex > index }"
        :aria-current="setup.onboardingIndex === index ? 'step' : undefined"
      >
        <span>{{
          index === 1 && setup.onboardingImportNote.includes('稍后')
            ? '—'
            : setup.onboardingIndex > index
              ? '✓'
              : index + 1
        }}</span
        >{{ label }}
      </li>
    </ol>
    <div v-if="setup.onboardingPhase === 'login'" class="login-confirm">
      <span>请在下方完成平台登录</span
      ><el-button type="primary" :loading="setup.pending" @click="setup.confirmLogin"
        >我已登录</el-button
      ><span v-if="setup.error" role="alert">{{ setup.error }}</span>
    </div>
  </section>
  <section
    v-if="showing && setup.onboardingPhase === 'import'"
    class="new-store-content"
    aria-label="导入商品与学习"
  >
    <h1 v-if="!catalogStage">导入商品与学习</h1>
    <p v-if="simulationStore && setup.shop?.developerSimulation">
      模拟验收店将读取本店固定的本机样例。
    </p>
    <p v-else-if="!simulationStore && !supportsCatalog">
      此平台暂不支持自动导入，可选择资料文件或稍后导入。
    </p>
    <el-alert
      v-if="importing.submissionUnknown"
      title="任务提交结果未确认，请到知识库核对，勿重复提交。"
      type="warning"
      :closable="false"
    />
    <template v-if="!importing.jobId && !importing.submissionUnknown">
      <div v-if="catalogStage && !importing.catalog" class="catalog-start">
        <div class="catalog-scene">
          <div
            v-if="importing.busy && jobEchoTitles.length"
            class="catalog-echoes"
            aria-hidden="true"
          >
            <span
              v-for="(_, slot) in jobEchoTitles.slice(0, 3)"
              :key="slot"
              class="catalog-echo product-echo"
              @animationiteration="echoTurns[slot] = (echoTurns[slot] ?? 0) + 1"
              >{{ jobEchoTitles[(slot + (echoTurns[slot] ?? 0) * 3) % jobEchoTitles.length] }}</span
            >
          </div>
          <div
            class="catalog-ring"
            :class="{ spinning: importing.busy && readPercent === null }"
            :role="importing.busy ? 'progressbar' : undefined"
            aria-label="读取在售商品"
            :aria-valuenow="readPercent ?? undefined"
          >
            <svg viewBox="0 0 100 100" aria-hidden="true">
              <circle cx="50" cy="50" r="44" />
              <circle
                v-if="importing.busy"
                class="arc"
                cx="50"
                cy="50"
                r="44"
                pathLength="100"
                :stroke-dasharray="(readPercent ?? 24) + ' 100'"
              />
            </svg>
            <span v-if="!importing.busy" class="catalog-prompt"
              >点击下方按钮<br /><strong>开始读取</strong></span
            >
            <b v-else>{{
              readPercent === null
                ? importing.readProgress?.count
                  ? importing.readProgress.count + ' 件'
                  : '读取中'
                : readPercent + '%'
            }}</b>
          </div>
        </div>
        <el-button
          type="primary"
          :disabled="importing.busy"
          data-onboarding-start
          @click="importing.loadCatalog"
          >{{ importing.busy ? '正在读取…' : '读取在售商品' }}</el-button
        >
        <span v-if="importing.error" role="alert">{{ importing.error }}</span>
      </div>
      <el-button
        v-if="!catalogStage && !importing.preview"
        :disabled="importing.busy"
        data-onboarding-start
        @click="simulationStore ? importing.loadSimulation() : importing.chooseFiles()"
        >{{ simulationStore ? '读取模拟样例' : '选择资料文件' }}</el-button
      >
      <div v-if="visibleCatalog" class="import-selection catalog-picker">
        <h2>{{ viewOnlyCatalog ? '在售商品目录' : '选择在售商品' }}</h2>
        <p>{{ setup.shop?.storeName }} · 已读取 {{ importing.catalog?.items.length }} 件</p>
        <p v-if="!visibleCatalog.complete">商品范围尚未核全。</p>
        <input
          v-model="search"
          type="search"
          aria-label="搜索已读取商品"
          placeholder="搜索商品名称、ID 或编码"
        />
        <KnowledgeCatalogTable
          v-model:selected="importing.selected"
          :catalog="visibleCatalog"
          :view-only="viewOnlyCatalog"
          :busy="importing.busy"
          :load-thumbnail="importing.thumbnail"
        />
        <p v-if="!matches.length">{{ search ? '没有匹配的商品' : '本次未读取到商品' }}</p>
        <div class="catalog-actions">
          <span v-if="!viewOnlyCatalog">已选 {{ importing.selected.length }} 件</span>
          <el-button :disabled="importing.busy" @click="importing.loadCatalog">重新读取</el-button>
          <template v-if="pageCount > 1">
            <el-button :disabled="page === 1" @click="page--">上一页</el-button>
            <span>{{ page }} / {{ pageCount }}</span>
            <el-button :disabled="page >= pageCount" @click="page++">下一页</el-button>
          </template>
          <el-button
            v-if="!viewOnlyCatalog"
            type="primary"
            :disabled="!importing.selected.length || importing.busy"
            @click="importing.startImport('collect')"
            >确认导入商品</el-button
          >
        </div>
      </div>
      <div v-if="importing.preview" class="import-selection">
        <p>
          预览：{{ importing.preview.files }} 个文件，{{ importing.preview.parts }} 段资料，{{
            importing.preview.duplicates
          }}
          段重复
        </p>
        <p v-for="warning in importing.preview.warnings" :key="warning">{{ warning }}</p>
        <ul>
          <li v-for="(row, index) in importing.preview.rows.slice(0, 20)" :key="index">
            {{ row.label }} · {{ row.target }}：{{ row.text.slice(0, 160) }}
          </li>
        </ul>
        <el-button
          type="primary"
          :disabled="importing.busy"
          @click="importing.startImport('import')"
          >确认导入资料</el-button
        >
      </div>
    </template>
    <div v-if="importing.jobId" class="import-progress" aria-live="polite">
      <div class="job-overview">
        <div class="catalog-scene job-scene">
          <div
            v-if="importing.activeJob && jobEchoTitles.length"
            class="catalog-echoes"
            aria-hidden="true"
          >
            <span
              v-for="(_, slot) in jobEchoTitles.slice(0, 3)"
              :key="slot"
              class="catalog-echo product-echo"
              @animationiteration="echoTurns[slot] = (echoTurns[slot] ?? 0) + 1"
              >{{ jobEchoTitles[(slot + (echoTurns[slot] ?? 0) * 3) % jobEchoTitles.length] }}</span
            >
          </div>
          <div
            class="catalog-ring"
            :class="{ spinning: importing.activeJob && importing.percent === null }"
            role="progressbar"
            :aria-label="importing.job?.kind === 'learn' ? '学习进度' : '导入进度'"
            :aria-valuenow="importing.percent ?? undefined"
          >
            <svg viewBox="0 0 100 100" aria-hidden="true">
              <circle cx="50" cy="50" r="44" />
              <circle
                v-if="importing.percent !== null || importing.activeJob"
                class="arc"
                cx="50"
                cy="50"
                r="44"
                pathLength="100"
                :stroke-dasharray="(importing.percent ?? 24) + ' 100'"
              />
            </svg>
            <b>{{
              importing.percent !== null
                ? importing.percent + '%'
                : importing.activeJob
                  ? '处理中'
                  : '已停止'
            }}</b>
          </div>
        </div>
        <div class="job-summary">
          <h2>
            {{
              importing.job?.kind === 'learn' || (!importing.job && importing.imported)
                ? '模型学习'
                : '资料导入'
            }}
          </h2>
          <p v-if="importing.job">
            已处理 {{ importing.job.progress.completed }} /
            {{ importing.job.progress.total ?? '总数待确认' }}
          </p>
          <LearningRateLimitWait :job="importing.job">
            <el-button :disabled="importing.busy" @click="importing.pause()">暂停学习</el-button>
            <el-button :disabled="importing.busy" @click="importing.cancel()">取消任务</el-button>
          </LearningRateLimitWait>
          <div
            v-if="
              importing.job?.kind === 'learn' &&
              importing.job.status === 'paused' &&
              importing.job.checkpoint.state === 'ready'
            "
          >
            <p v-if="importing.job.error">{{ importing.job.error }}</p>
            <el-button :disabled="importing.busy" @click="importing.resume()">继续学习</el-button>
            <el-button :disabled="importing.busy" @click="importing.cancel()">取消任务</el-button>
          </div>
          <div v-if="learningMaterial" class="learning-material">
            <p v-if="learningMaterial.product || learningMaterial.id">
              正在学习 <strong>{{ learningMaterial.product }}</strong>
              <small v-if="learningMaterial.id">商品 ID {{ learningMaterial.id }}</small>
            </p>
            <p>
              {{ learningMaterial.image ? '图片资料' : '文字资料' }} · {{ learningMaterial.label }}
            </p>
            <p v-if="learningMaterial.excerpt" class="learning-note">
              {{ learningMaterial.excerpt }}
            </p>
          </div>
          <div v-if="readyToLearn">
            <el-button
              type="primary"
              :loading="Boolean(importing.learningStatus)"
              :disabled="importing.busy || importing.submissionUnknown"
              @click="importing.startLearning"
              >{{ importing.learningStatus || '开始学习' }}</el-button
            >
            <el-alert
              v-if="importing.error"
              :title="importing.error"
              type="error"
              :closable="false"
            />
            <p class="learning-note">学习会消耗模型调用额度，结果需审核后才能用于接待。</p>
          </div>
          <p v-if="collectionDetails?.id">
            正在读取 <strong>{{ collectionDetails.title || collectionDetails.id }}</strong>
            <span v-if="collectionDetails.title">（商品 ID {{ collectionDetails.id }}）</span>
            <span v-if="collectionDetails.step"> · {{ collectionDetails.step }}</span>
          </p>
        </div>
      </div>
      <div v-if="collectionDetails" class="collection-details">
        <div v-if="collectionDetails.rows.length" class="collection-results">
          <article v-for="row in collectionDetails.rows" :key="row.productId">
            <KnowledgeThumbnail
              v-if="row.thumbnailAssetId"
              :asset-id="row.thumbnailAssetId"
              :load="importing.assetThumbnail"
            />
            <KnowledgeThumbnail
              v-else-if="
                importing.catalog?.items.some(
                  (item) => item.productId === row.productId && item.hasThumbnail,
                )
              "
              :asset-id="row.productId"
              :load="importing.thumbnail"
            />
            <span v-else class="result-no-image">暂无图</span>
            <div>
              <strong>{{ row.title }}</strong> · 商品 ID {{ row.productId }}
              <p>
                {{
                  { complete: '已读取详情', partial: '部分详情已读取', unavailable: '未取得详情' }[
                    row.detail
                  ]
                }}
                · SKU {{ row.skuCount ?? '数量未确认' }} · 已读价格 {{ row.skuPrices }} 项 ·
                已读库存 {{ row.skuStocks }} 项 · 图片 {{ row.acquiredImages }} /
                {{ row.expectedImages }} 张
              </p>
              <p v-for="(issue, index) in row.limitations" :key="index">{{ issue }}</p>
            </div>
          </article>
        </div>
      </div>
    </div>
    <p v-if="importing.notice && !catalogStage" role="status">{{ importing.notice }}</p>
    <el-alert
      v-if="!readyToLearn && importing.error && (!catalogStage || importing.catalog)"
      :title="importing.error"
      type="error"
      :closable="false"
    />
    <footer
      v-if="
        !readyToLearn && (!catalogStage || importing.catalog || setup.shop?.platform === 'xianyu')
      "
    >
      <el-button
        :disabled="importing.busy"
        type="primary"
        data-onboarding-skip
        @click="setup.startOnboardingSettings(importing.activeJob)"
        >{{
          importing.activeJob
            ? '后台执行并继续设置'
            : importing.imported || (importing.catalog && viewOnlyCatalog)
              ? '开始设置'
              : '稍后导入，开始设置'
        }}</el-button
      >
    </footer>
  </section>
  <section
    v-if="showing && setup.onboardingPhase === 'complete'"
    class="new-store-content complete"
    aria-label="新店铺设置完成"
  >
    <h1>设置完成</h1>
    <p>本店客服设置已保存。</p>
    <el-button type="primary" @click="finish">返回店铺首页</el-button>
  </section>
</template>
<style scoped>
.collection-details {
  overflow-wrap: anywhere;
}
.collection-results {
  max-height: 15rem;
  overflow: auto;
  margin: 10px 0;
}
.result-no-image {
  width: 52px;
  height: 52px;
  display: grid;
  place-items: center;
  border-radius: 6px;
  background: #f4f6fa;
  color: #667085;
  font-size: 12px;
}
.collection-results article {
  display: grid;
  grid-template-columns: 54px minmax(0, 1fr);
  gap: 12px;
  align-items: center;
  border-top: 1px solid #e2e6ed;
  padding: 8px 0;
}
.collection-results article p {
  margin: 4px 0 0;
  font-size: 14px;
  color: #505968;
}

:global(.el-overlay:has(.onboarding-exit-box)) {
  z-index: 6000 !important;
}
.new-store-header {
  position: absolute;
  left: 300px;
  right: 0;
  top: 72px;
  height: 144px;
  box-sizing: border-box;
  padding: 8px 20px;
  background: #fff;
  border-bottom: 1px solid #dce5f4;
  z-index: 5000;
  overflow: hidden;
}
.new-store-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 24px;
}
.new-store-title button {
  border: 0;
  background: transparent;
  color: #53729c;
  cursor: pointer;
}
.new-store-steps {
  display: flex;
  gap: 10px;
  list-style: none;
  padding: 6px 0;
  margin: 0;
  overflow-x: auto;
  white-space: nowrap;
}
.new-store-steps li {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  color: #8291a8;
  font-size: 12px;
}
.new-store-steps li span {
  border-radius: 50%;
  background: #eef2f7;
  min-width: 23px;
  height: 23px;
  display: grid;
  place-items: center;
}
.new-store-steps .current {
  color: #2763eb;
  font-weight: 600;
}
.new-store-steps .current span {
  background: #2763eb;
  color: white;
}
.new-store-steps .done {
  color: #159c6b;
}
.login-confirm {
  display: flex;
  align-items: center;
  gap: 14px;
  font-size: 13px;
  height: 44px;
}
.login-confirm [role='alert'] {
  color: #c53636;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.new-store-content {
  position: absolute;
  inset: 216px 0 0 300px;
  background: #f7f9fd;
  z-index: 4001;
  padding: 30px;
  overflow: auto;
  box-sizing: border-box;
}
.import-selection,
.import-progress {
  margin: 18px 0;
  padding: 20px;
  border: 1px solid #dce5f4;
  border-radius: 12px;
  background: white;
}
.import-selection :deep(.el-checkbox-group) {
  max-height: 240px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.import-selection li {
  margin: 8px 0;
  overflow-wrap: anywhere;
}
.new-store-content footer {
  margin-top: 30px;
}
.complete {
  text-align: center;
  padding-top: 100px;
}
.catalog-start {
  container: catalog-start / inline-size;
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 18px;
}
.catalog-start .el-button {
  min-width: 152px;
  height: 42px;
  border-radius: 9px;
}
.catalog-scene {
  position: relative;
  display: grid;
  place-items: center;
  width: min(100%, 850px);
  padding: 44px 0;
  isolation: isolate;
  background: radial-gradient(ellipse closest-side, #e6edff99, transparent);
}
.catalog-prompt {
  text-align: center;
  font-size: 14px;
  line-height: 1.7;
  color: #526987;
}
.catalog-prompt strong {
  display: block;
  font-size: 24px;
  color: #213959;
}
.catalog-prompt br {
  display: none;
}
.catalog-echoes {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.catalog-echo {
  position: absolute;
  max-width: 25%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: clamp(14px, 2vw, 21px);
  font-weight: 600;
  letter-spacing: 0.06em;
  color: #4769ab;
  opacity: 0;
  animation: catalog-echo 6s ease-in-out infinite;
}
.product-echo {
  padding-inline: 0.55em;
  text-overflow: clip;
  mask-image: linear-gradient(to right, transparent, #000 12%, #000 88%, transparent);
}
.catalog-echo:nth-child(1) {
  left: 7%;
  top: 22%;
}
.catalog-echo:nth-child(2) {
  right: 7%;
  bottom: 23%;
  animation-delay: 2s;
}
.catalog-echo:nth-child(3) {
  right: 17%;
  top: 5%;
  animation-delay: 4s;
}
@keyframes catalog-echo {
  0%,
  33%,
  100% {
    opacity: 0;
    transform: translateY(6px);
  }
  7%,
  20% {
    opacity: 0.85;
    transform: translateY(0);
  }
  32% {
    opacity: 0;
    transform: translateY(-5px);
  }
}
@container catalog-start (max-width: 560px) {
  .catalog-echo:nth-child(1),
  .catalog-echo:nth-child(3) {
    top: 2%;
  }
  .catalog-echo:nth-child(2) {
    bottom: 2%;
  }
  .catalog-echo {
    max-width: 60%;
  }
}
.job-overview {
  display: grid;
  grid-template-columns: minmax(250px, 42%) minmax(0, 1fr);
  align-items: center;
  gap: 24px;
}
.learning-note {
  color: #61728a;
  font-size: 13px;
}
.job-summary {
  overflow-wrap: anywhere;
}
.job-summary p {
  margin: 8px 0;
  line-height: 1.6;
}
.job-scene {
  padding: 24px 0;
}
@media (max-width: 900px) {
  .job-overview {
    grid-template-columns: 1fr;
    gap: 8px;
  }
}
.catalog-ring {
  width: clamp(160px, 18vw, 206px);
  aspect-ratio: 1;
  border-radius: 50%;
  background: radial-gradient(circle, #fff 0%, #fff9 66%, transparent 68%);

  display: grid;
  place-items: center;
  position: relative;
  color: #253a62;
  font-size: 30px;
  font-variant-numeric: tabular-nums;
}
.catalog-ring svg {
  position: absolute;
  inset: 0;
  transform: rotate(-90deg);
}
.catalog-ring circle {
  fill: none;
  stroke: #dfe6f4;
  stroke-width: 3;
}
.catalog-ring .arc {
  stroke: #486cf0;
  stroke-linecap: round;
  transition: stroke-dasharray 0.4s ease;
}
.spinning svg {
  animation: catalog-turn 1.15s linear infinite;
}
@keyframes catalog-turn {
  to {
    transform: rotate(270deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .catalog-echo,
  .spinning svg {
    animation: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .catalog-echo:first-child {
    opacity: 0.8;
  }
}
.catalog-picker {
  --km-border: #e0e6ef;
  max-width: 1040px;
  margin: auto;
  font-size: 14px;
}
.catalog-picker h2 {
  font-size: 21px;
  margin: 0;
}
.catalog-picker p,
.catalog-actions span {
  color: #61728a;
}
.catalog-picker input[type='search'] {
  width: min(360px, 100%);
  padding: 9px 12px;
  border: 1px solid #d4dcea;
  border-radius: 7px;
  font: inherit;
}
.catalog-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.catalog-actions span:first-child {
  margin-right: auto;
}
</style>
