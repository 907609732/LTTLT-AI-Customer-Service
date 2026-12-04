<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useShopSetupStore } from '../setup-store'
import { useTask } from '@/shared/ui/use-task'
import { SIM_PLATFORM_ID } from '@/shared/contracts/simulation'
import { isMerchantWebPlatform, merchantWebEntries } from '@/shared/contracts/merchant-web'
import { platformBrand } from '@/shared/ui/platform-brand'
import { getDesktop } from '@/shared/platform/desktop'
async function openGuide(id: string, event: MouseEvent) {
  const desktop = getDesktop()
  if (!desktop.isElectron) return
  event.preventDefault()
  try {
    await desktop.openExternal(guideUrl(id))
  } catch {
    task.error.value = '无法打开教程，请检查默认浏览器后重试'
  }
}
function guideUrl(id: string) {
  return 'https://lttlt.top/guides/store/' + encodeURIComponent(id) + '/'
}
const props = withDefaults(defineProps<{ modelValue?: boolean }>(), { modelValue: false })
const emit = defineEmits<{ 'update:modelValue': [visible: boolean] }>()
const runtime = useRuntimeStore(),
  task = useTask(),
  router = useRouter()
const setup = useShopSetupStore()
const platform = ref(''),
  createdId = ref('')
const showOptions = ref(false),
  storeName = ref('')
const simulated = computed(() => platform.value === SIM_PLATFORM_ID)
const simAvailable = computed(() =>
  runtime.snapshot.capabilities.platforms.some((item) => item.id === SIM_PLATFORM_ID),
)
const catalog = [
  { id: 'pdd-web', label: '多多店铺', mode: '网页' },
  ...merchantWebEntries.map((entry) => ({ ...entry, mode: '网页', addon: '' })),
  { id: 'qianniu', label: '淘宝店铺', mode: '千牛客户端', addon: 'qianniu' },
  { id: 'xianyu', label: '闲鱼店铺', mode: '网页' },
]
const platforms = computed(() =>
  catalog.map((item) => {
    const capability = runtime.snapshot.capabilities.platforms.find(
      (entry) => entry.id === (item.addon || item.id),
    )
    const availability =
      capability?.availability ?? (item.addon ? 'addon-missing' : capability ? 'ready' : 'disabled')
    const available = availability === 'ready'
    return {
      ...item,
      icon: platformBrand(item.id).icon,
      available,
      selectable: available || runtime.snapshot.capabilities.sourcePlatformDevelopment === true,
      fullyIntegrated: available && !isMerchantWebPlatform(item.id),
      availability,
      reason: capability?.reason ?? '',
    }
  }),
)
function statusText(item: (typeof platforms.value)[number]): string {
  if (item.fullyIntegrated) return '已开通'
  if (item.available) return '网页后台'
  if (item.availability === 'addon-missing') return '缺少加载项'
  if (item.availability === 'not-ready') return '待就绪'
  return '未开通'
}
const selected = computed(() => platforms.value.find((item) => item.id === platform.value))
const canSubmit = computed(
  () =>
    runtime.available &&
    Boolean(runtime.snapshot.workspaceId) &&
    (simulated.value
      ? simAvailable.value && Boolean(storeName.value.trim())
      : Boolean(selected.value?.selectable)),
)
let draftVersion = 0
function reset() {
  draftVersion++
  platform.value = ''
  showOptions.value = false
  storeName.value = ''
  createdId.value = ''
  task.error.value = ''
}
watch(
  () => props.modelValue,
  (visible) => {
    if (visible) reset()
  },
)
watch(() => runtime.snapshot.workspaceId, reset)
function choose(id: string) {
  if (
    task.pending.value ||
    createdId.value ||
    !(id === SIM_PLATFORM_ID
      ? simAvailable.value
      : platforms.value.some((item) => item.id === id && item.selectable))
  )
    return
  if (platform.value !== id) storeName.value = ''
  platform.value = id
  task.error.value = ''
}
function close() {
  if (!task.pending.value) emit('update:modelValue', false)
}
async function save() {
  if (!canSubmit.value || task.pending.value) return
  const version = draftVersion,
    workspace = runtime.snapshot.workspaceId
  const current = () => version === draftVersion && workspace === runtime.snapshot.workspaceId
  const ok = await task.run(async () => {
    if (!createdId.value) {
      const result = await runtime.run({
        action: 'add-store',
        values: {
          platform: platform.value,
          // 注册表要求闲鱼有非空名称；登录后由身份同步替换该占位名。
          ...(simulated.value ||
          platform.value === 'xianyu' ||
          isMerchantWebPlatform(platform.value)
            ? { storeName: storeName.value.trim() || selected.value?.label }
            : {}),
        },
      })
      if (!current()) throw new Error('工作区已切换，请重新选择平台')
      if (typeof result.data.id !== 'string' || !result.data.id)
        throw new Error('添加店铺未返回有效店铺编号')
      // 创建成功后保留编号，打开失败只重试打开，不重复建立店铺记录。
      createdId.value = result.data.id
    }
    runtime.selectedStoreId = createdId.value
    if (simulated.value) {
      await router.push('/')
      if (current()) emit('update:modelValue', false)
      return
    }
    try {
      await runtime.run({ action: 'open-store', storeId: createdId.value })
    } catch (error) {
      throw new Error(
        `店铺已添加，登录界面打开失败：${error instanceof Error ? error.message : String(error)}。可重试或从左侧店铺继续打开。`,
      )
    }
    if (!current()) throw new Error('工作区已切换，请在当前工作区重新打开店铺')
    await router.push('/')
    if (!current()) return
    // 先收起弹窗，再让主布局的呈现监听器显示平台，避免登录页覆盖弹窗。
    emit('update:modelValue', false)
    if (!isMerchantWebPlatform(platform.value)) runtime.platformStoreId = createdId.value
  })
  if (ok && current()) {
    if (simulated.value) setup.open(createdId.value)
    else if (platform.value === 'jd' || !isMerchantWebPlatform(platform.value))
      setup.queueAfterLogin(createdId.value)
  }
}
</script>
<template>
  <el-dialog
    :model-value="modelValue"
    class="add-platform-dialog"
    width="630px"
    align-center
    append-to-body
    :show-close="!task.pending.value"
    :close-on-click-modal="!task.pending.value"
    :close-on-press-escape="!task.pending.value"
    @update:model-value="close"
  >
    <template #header
      ><strong>添加店铺</strong
      ><span class="add-platform-subtitle">每次选择一个平台</span></template
    >
    <form class="add-platform-form" @submit.prevent="save">
      <div class="add-platform-scroll">
        <div class="add-platform-guide">
          <strong>选择平台后，添加店铺即可进入登录。</strong>
          <div><span>网页：独立登录</span><span>客户端：在对应客户端完成登录</span></div>
        </div>
        <h3>平台选择</h3>
        <div class="add-platform-grid" role="group" aria-label="店铺平台选择">
          <div v-for="item in platforms" :key="item.id" class="platform-guide-card">
            <button
              type="button"
              :data-platform="item.id"
              :class="['add-platform-card', { selected: platform === item.id }]"
              :aria-pressed="platform === item.id"
              :title="item.reason || undefined"
              :disabled="!item.selectable || task.pending.value || Boolean(createdId)"
              @click="choose(item.id)"
            >
              <img :src="item.icon" alt="" /><span class="add-platform-name">{{ item.label }}</span>
              <span :class="['add-platform-mode', { client: item.id === 'qianniu' }]">{{
                item.mode
              }}</span>
              <span
                :class="[
                  'add-platform-status',
                  {
                    available: item.fullyIntegrated,
                    developing: item.availability === 'not-ready',
                  },
                ]"
                >{{ statusText(item) }}</span
              >
            </button>
            <a
              v-if="item.id === 'qianniu'"
              :href="guideUrl(item.id)"
              target="_blank"
              rel="noopener noreferrer"
              :aria-label="item.label + item.mode + '设置教程'"
              @click="openGuide(item.id, $event)"
              >设置教程 ↗</a
            >
          </div>
        </div>
        <p v-if="selected?.reason" class="add-platform-hint">
          {{ selected.reason }}
        </p>
        <p v-if="platform === 'jd'" class="add-platform-hint">
          在本店京麦后台登录并进入商品管理后，回到新店引导读取并勾选商品；之后也可在知识库导入在售商品。京东聊天同步、自动接待和订单采集未接入。
        </p>
        <p v-else-if="isMerchantWebPlatform(platform)" class="add-platform-hint">
          使用独立网页后台登录，目前支持手动接待。
        </p>
        <div
          v-if="simAvailable || platform === 'xianyu' || isMerchantWebPlatform(platform)"
          class="add-platform-options"
        >
          <button
            type="button"
            :disabled="task.pending.value || Boolean(createdId)"
            :aria-expanded="showOptions"
            @click="showOptions = !showOptions"
          >
            更多选项
          </button>
          <div v-if="showOptions">
            <button
              v-if="simAvailable"
              type="button"
              aria-label="本机模拟店铺入口"
              :disabled="task.pending.value || Boolean(createdId)"
              @click="choose(SIM_PLATFORM_ID)"
            >
              本机模拟店铺（仅供演练）
            </button>
            <p v-if="simulated">模拟店铺只在本机运行，不连接真实平台或买家。</p>
            <label v-if="simulated || platform === 'xianyu' || isMerchantWebPlatform(platform)">
              {{ simulated ? '模拟店铺名称' : '店铺名称（可选）' }}
              <el-input
                v-model="storeName"
                aria-label="店铺名称"
                maxlength="40"
                :disabled="task.pending.value || Boolean(createdId)"
                :placeholder="
                  simulated
                    ? '输入模拟店铺名称'
                    : platform === 'xianyu'
                      ? '留空后将从登录账号识别'
                      : '输入店铺简称'
                "
              />
            </label>
          </div>
        </div>
      </div>
      <div class="add-platform-bottom">
        <el-alert
          v-if="task.error.value"
          :title="task.error.value"
          type="error"
          :closable="false"
        />
        <div class="add-platform-actions">
          <span class="add-platform-selection">{{
            simulated
              ? '本机模拟店铺'
              : selected
                ? `${selected.label} · ${selected.mode}`
                : '请选择一个平台'
          }}</span
          ><span class="add-platform-count">启动数 1</span
          ><el-button aria-label="取消添加店铺" :disabled="task.pending.value" @click="close"
            >取消</el-button
          ><el-button
            type="primary"
            native-type="submit"
            :loading="task.pending.value"
            :disabled="!canSubmit"
            >{{ createdId ? '重试打开' : '添加店铺' }}</el-button
          >
        </div>
      </div>
    </form>
  </el-dialog>
</template>
<style src="../add-platform.css"></style>
