<script setup lang="ts">
import InitialProductLearning from './InitialProductLearning.vue'
import AppActionButton from '@/shared/ui/AppActionButton.vue'
import ShopWizardSteps from './ShopWizardSteps.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { platformBrand } from '@/shared/ui/platform-brand'
import { isMerchantWebPlatform } from '@/shared/contracts/merchant-web'
import { SIM_PLATFORM_ID } from '@/shared/contracts/simulation'
import {
  LearningRateLimitWait,
  KnowledgeThumbnail,
  KnowledgeCatalogTable,
  collectionIssueLabel,
  openKnowledgeManager,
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
  '读取商品',
  '开始配置',
  '客服风格',
  '物流与发货',
  '接待设置',
  '售后政策',
  '确认信息',
  '完成',
]
const showing = computed(() => Boolean(setup.onboardingPhase && !setup.returnAvailable))
const importing = computed(() => setup.onboarding)
const platformIcon = computed(() => platformBrand(setup.shop?.platform ?? '').icon)
const intro = computed(
  () =>
    setup.onboardingPhase === 'settings' && setup.step === 0 && !setup.viewingOnboardingProducts,
)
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
const merchantLogin = computed(() => isMerchantWebPlatform(setup.shop?.platform ?? ''))
const simulationStore = computed(() => setup.shop?.platform === SIM_PLATFORM_ID)
const simulationSample = computed(
  () => simulationStore.value && Boolean(setup.shop?.developerSimulation),
)
const viewOnlyCatalog = computed(
  () => setup.viewingOnboardingProducts || !importing.value.canCollect,
)
const supportsCatalog = computed(
  () => setup.shop?.platform === 'pdd-web' || setup.shop?.platform === 'xianyu',
)
const catalogStage = computed(
  () => supportsCatalog.value && !importing.value.jobId && !importing.value.submissionUnknown,
)
const sourceAction = computed(() => {
  if (supportsCatalog.value) return { label: '读取在售商品', run: importing.value.loadCatalog }
  if (simulationSample.value) return { label: '读取模拟样例', run: importing.value.loadSimulation }
  return { label: '选择资料文件', run: importing.value.chooseFiles }
})
const collectionReady = computed(
  () => importing.value.canStartLearning && !setup.viewingOnboardingProducts,
)
const partialCollection = computed(() => importing.value.partialCollection)
const canRetryReading = computed(
  () =>
    !setup.viewingOnboardingProducts &&
    !collectionReady.value &&
    !importing.value.busy &&
    !importing.value.submissionUnknown &&
    ['failed', 'cancelled', 'needs-confirmation'].includes(importing.value.job?.status ?? ''),
)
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
async function continueAfterReading() {
  if (showing.value) await setup.startOnboardingSettings()
}
async function openLearningPage() {
  const target = setup.storeId
  setup.pauseForConfiguration()
  try {
    await openKnowledgeManager(target, { tab: 'products' })
  } catch (cause) {
    if (setup.storeId === target) setup.resume()
    ElMessage.error(cause instanceof Error ? cause.message : String(cause))
  }
}
async function finish() {
  setup.finish()
  runtime.platformStoreId = ''
  await router.push('/')
}
</script>
<template>
  <section
    v-if="showing"
    class="new-store-header"
    :class="{ 'intro-header': intro }"
    aria-label="新店铺引导"
  >
    <div class="new-store-title">
      <img v-if="platformIcon" class="new-store-icon" :src="platformIcon" alt="" />
      <span v-else class="new-store-icon" aria-hidden="true">店</span>
      <strong>{{ setup.shop?.storeName || '添加店铺' }}</strong>
      <span class="new-store-heading">店铺配置</span>
    </div>
    <ShopWizardSteps
      class="new-store-steps"
      :steps="steps"
      :current="setup.onboardingIndex"
      :passed-through="
        setup.onboardingPhase === 'settings' ? (setup.onboardingProductsPending ? 1 : 2) : undefined
      "
      label="新店铺设置步骤"
      :disabled="(index) => !setup.canSelectOnboardingStep(index)"
      @select="setup.selectOnboardingStep"
    />
    <div v-if="setup.onboardingPhase === 'login'" class="login-confirm">
      <span>{{
        merchantLogin
          ? '请在独立商家后台完成登录，再返回这里确认'
          : simulationStore
            ? '本机模拟店铺已打开后即可继续'
            : '请在下方完成平台登录'
      }}</span
      ><AppActionButton highlight :loading="setup.pending" @click="setup.confirmLogin">{{
        merchantLogin && !setup.shop?.runtime.open
          ? '打开商家后台'
          : simulationStore
            ? '继续'
            : '我已登录'
      }}</AppActionButton
      ><span v-if="setup.error" role="alert">{{ setup.error }}</span>
    </div>
  </section>
  <section
    v-if="showing && (setup.onboardingPhase === 'import' || setup.viewingOnboardingProducts)"
    class="new-store-content"
    aria-label="读取商品"
  >
    <el-alert v-if="setup.error" :title="setup.error" type="error" :closable="false" />
    <InitialProductLearning
      collection-only
      require-saved-products
      @open-products="openLearningPage"
      :catalog-state="
        importing.catalog
          ? importing.catalog.complete &&
            importing.catalog.items.length &&
            importing.catalog.items.every((item) => item.imported)
            ? 'imported'
            : 'pending'
          : undefined
      "
      :store-id="setup.storeId"
      :workspace-id="runtime.snapshot.workspaceId"
      :show-task="
        Boolean(
          importing.jobId || importing.busy || importing.preview || importing.submissionUnknown,
        )
      "
    >
      <template #continue>
        <el-button
          v-if="!setup.viewingOnboardingProducts"
          :loading="setup.pending"
          @click="setup.startOnboardingSettings(true)"
        >
          继续设置
        </el-button>
      </template>
      <el-alert
        v-if="importing.submissionUnknown"
        title="任务提交结果未确认，请到知识库核对，勿重复提交。"
        type="warning"
        :closable="false"
      />
      <template v-if="!importing.jobId && !importing.submissionUnknown">
        <div v-if="setup.viewingOnboardingProducts && !visibleCatalog">
          <AppActionButton @click="openLearningPage">查看商品资料</AppActionButton>
        </div>
        <div
          v-if="!setup.viewingOnboardingProducts && !importing.catalog && !importing.preview"
          class="catalog-start"
        >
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
                >{{
                  jobEchoTitles[(slot + (echoTurns[slot] ?? 0) * 3) % jobEchoTitles.length]
                }}</span
              >
            </div>
            <div
              class="catalog-ring"
              :class="{ spinning: importing.busy && readPercent === null }"
              :role="importing.busy ? 'progressbar' : undefined"
              :aria-label="sourceAction.label"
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
              <span v-if="!importing.busy" class="catalog-prompt"><strong>读取商品</strong></span>
              <b v-else>{{
                readPercent === null
                  ? importing.readProgress?.count
                    ? importing.readProgress.count + ' 件'
                    : '读取中'
                  : readPercent + '%'
              }}</b>
            </div>
          </div>
          <AppActionButton
            :disabled="importing.busy"
            data-onboarding-start
            @click="sourceAction.run"
            >{{ importing.busy ? '正在处理…' : sourceAction.label }}</AppActionButton
          >
          <span v-if="catalogStage && importing.error" role="alert">{{ importing.error }}</span>
        </div>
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
            <el-button
              v-if="!setup.viewingOnboardingProducts"
              :disabled="importing.busy"
              @click="importing.loadCatalog"
              >重新读取</el-button
            >
            <template v-if="pageCount > 1">
              <el-button :disabled="page === 1" @click="page--">上一页</el-button>
              <span>{{ page }} / {{ pageCount }}</span>
              <el-button :disabled="page >= pageCount" @click="page++">下一页</el-button>
            </template>
            <AppActionButton
              v-if="!viewOnlyCatalog"
              :disabled="!importing.selected.length || importing.busy"
              @click="importing.startImport('collect')"
              >确认导入商品</AppActionButton
            >
          </div>
        </div>
        <div v-if="!setup.viewingOnboardingProducts && importing.preview" class="import-selection">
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
          <AppActionButton :disabled="importing.busy" @click="importing.startImport('import')"
            >确认导入资料</AppActionButton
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
                >{{
                  jobEchoTitles[(slot + (echoTurns[slot] ?? 0) * 3) % jobEchoTitles.length]
                }}</span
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
            <div class="job-summary-heading">
              <div>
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
              </div>
            </div>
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
                {{ learningMaterial.image ? '图片资料' : '文字资料' }} ·
                {{ learningMaterial.label }}
              </p>
              <p v-if="learningMaterial.excerpt" class="learning-note">
                {{ learningMaterial.excerpt }}
              </p>
            </div>
            <el-alert
              v-if="partialCollection"
              :title="`${partialCollection.readyProductIds.size} 件已读取，${partialCollection.pendingCount} 件待核对`"
              description="可在知识库查看已保存的资料或重新读取待核对商品。"
              type="warning"
              :closable="false"
            />
            <div v-if="collectionReady">
              <AppActionButton :disabled="importing.busy" @click="openLearningPage">
                前往商品学习页
              </AppActionButton>
              <el-button
                :disabled="importing.busy || importing.submissionUnknown"
                data-onboarding-continue-reading
                @click="continueAfterReading"
              >
                继续设置
              </el-button>
              <el-alert
                v-if="importing.error"
                :title="importing.error"
                type="error"
                :closable="false"
              />
              <p class="learning-note">
                资料已保存。需要学习时，请到知识库商品页选择商品并手动开始。
              </p>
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
                    {
                      complete: '已读取详情',
                      partial: '部分详情已读取',
                      unavailable: '未取得详情',
                    }[row.detail]
                  }}
                  · SKU {{ row.skuCount ?? '数量未确认' }} · 已读价格 {{ row.skuPrices }} 项 ·
                  已读库存 {{ row.skuStocks }} 项 · 图片 {{ row.acquiredImages }} /
                  {{ row.expectedImages }} 张
                </p>
                <p v-for="(issue, index) in row.limitations" :key="index">
                  {{ collectionIssueLabel(issue) }}
                </p>
              </div>
            </article>
          </div>
        </div>
      </div>
      <p v-if="importing.notice && !catalogStage" role="status">{{ importing.notice }}</p>
      <el-alert
        v-if="!collectionReady && importing.error && (!catalogStage || importing.catalog)"
        :title="importing.error"
        type="error"
        :closable="false"
      />
      <el-button v-if="canRetryReading" @click="importing.reset()">重新读取</el-button>
      <footer
        v-if="
          !setup.viewingOnboardingProducts &&
          !collectionReady &&
          (setup.onboardingCatalogReviewed ||
            (importing.job?.kind === 'learn' && importing.job.status === 'succeeded'))
        "
      >
        <AppActionButton
          :disabled="importing.busy || importing.activeJob || importing.submissionUnknown"
          data-onboarding-continue-reading
          @click="continueAfterReading"
          >继续设置</AppActionButton
        >
      </footer>
    </InitialProductLearning>
    <footer v-if="setup.viewingOnboardingProducts">
      <AppActionButton
        :disabled="importing.busy"
        data-onboarding-return-settings
        @click="setup.returnToOnboardingSettings()"
        >返回配置</AppActionButton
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
    <AppActionButton @click="finish">返回店铺首页</AppActionButton>
  </section>
</template>
<style scoped src="./catalog-ring.css"></style>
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

.new-store-header {
  position: absolute;
  left: var(--sidebar-width, 300px);
  right: 0;
  top: var(--titlebar-height, 52px);
  height: calc(216px - var(--titlebar-height, 52px));
  box-sizing: border-box;
  padding: 16px clamp(14px, 3vw, 56px);
  background: #fff;
  border-bottom: 1px solid #dce5f4;
  z-index: 5000;
  overflow: hidden;
  container: shop-guide / inline-size;
}
.new-store-header.intro-header {
  height: calc(212px - var(--titlebar-height, 52px));
  background: #edf3fc;
  border-bottom: 0;
}
.new-store-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  max-width: 1440px;
  margin: 0;
  color: #172a48;
  font-size: 16px;
}
.new-store-title strong {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.new-store-icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  border-radius: 9px;
  color: #2355d8;
  background: #e3edff;
  object-fit: cover;
}
.new-store-heading {
  padding-left: 12px;
  border-left: 1px solid #cbd6e8;
  white-space: nowrap;
  font-weight: 650;
}
.intro-header .new-store-title {
  font-size: clamp(17px, 1.55cqw, 25px);
}
.new-store-steps {
  max-width: 1440px;
  margin: 0;
  padding: 10px 0;
}
.intro-header .new-store-steps {
  padding-top: 18px;
}
.login-confirm {
  display: flex;
  align-items: center;
  gap: 4px 14px;
  flex-wrap: wrap;
  font-size: 13px;
  min-height: 44px;
}
.login-confirm [role='alert'] {
  flex: 1 1 180px;
  min-width: 0;
  color: #c53636;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.new-store-content {
  position: absolute;
  inset: 216px 0 0 var(--sidebar-width, 300px);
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
  text-align: right;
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
.job-summary-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 24px;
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
