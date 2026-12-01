<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { SIM_PLATFORM_ID, SIM_PLATFORM_LABEL } from '@/shared/contracts/simulation'
import {
  jingmaiAccountResultSchema,
  jingmaiClientStatusSchema,
  type JingmaiClientStatus,
  type JingmaiShop,
} from '@/shared/contracts/jingmai'
import {
  qianniuAccessMessage,
  qianniuAccountsSchema,
  type QianniuAccount,
} from '@/shared/contracts/qianniu'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useShopSetupStore } from '../setup-store'
import { useTask } from '@/shared/ui/use-task'
import { platformBrand } from '@/shared/ui/platform-brand'
const props = withDefaults(defineProps<{ modelValue?: boolean }>(), { modelValue: false })
const emit = defineEmits<{ 'update:modelValue': [visible: boolean] }>()
const runtime = useRuntimeStore(),
  task = useTask(),
  router = useRouter()
const setup = useShopSetupStore()
const name = ref(''),
  platform = ref(''),
  simulation = ref(false),
  createdId = ref('')
const qianniuAccounts = ref<QianniuAccount[]>([])
const qianniuServiceId = ref('')
const qianniuMessage = ref('')
const jingmaiStatus = ref<JingmaiClientStatus>()
const jingmaiAccount = ref<JingmaiShop>()
const jingmaiMessage = ref('')
const jingmaiWindowLabels: Record<JingmaiClientStatus['client'], string> = {
  'not-running': '未运行',
  running: '运行中，窗口未打开',
  'window-open': '窗口已打开',
  'multiple-windows': '多个窗口已打开',
  unverified: '无法验证',
}
const brandIcon = (id: string) => platformBrand(id).icon ?? ''
const catalog = [
  { id: 'pdd-web', label: '多多店铺', mode: '网页', icon: brandIcon('pdd-web') },
  { id: 'pdd-client', label: '多多店铺', mode: '客户端', icon: brandIcon('pdd-client') },
  { id: 'doudian-web', label: '抖店店铺', mode: '网页', icon: brandIcon('doudian-web') },
  { id: 'doudian-client', label: '抖店店铺', mode: '客户端', icon: brandIcon('doudian-client') },
  { id: 'kuaishou', label: '快手店铺', mode: '网页', icon: brandIcon('kuaishou') },
  { id: 'jd', label: '京麦店铺', mode: '客户端', icon: brandIcon('jd') },
  { id: 'dewu', label: '得物店铺', mode: '客户端', icon: brandIcon('dewu') },
  { id: 'qianniu', label: '千牛店铺', mode: '客户端', icon: brandIcon('qianniu') },
  { id: 'qianfan', label: '千帆店铺', mode: '客户端', icon: brandIcon('qianfan') },
  { id: 'wechat', label: '微信店铺', mode: '网页', icon: brandIcon('wechat') },
  { id: 'xianyu', label: '闲鱼店铺', mode: '网页', icon: brandIcon('xianyu') },
]
const canOpenJingmai = computed(
  () =>
    runtime.available &&
    Boolean(runtime.snapshot.workspaceId) &&
    runtime.snapshot.capabilities.jingmaiClientLauncher === true,
)
const isJingmai = computed(() => platform.value === 'jd')
const platformId = computed(() => (platform.value === 'jd' ? 'jingmai' : platform.value))
const jingmaiAvailable = computed(() =>
  runtime.snapshot.capabilities.platforms.some((row) => row.id === 'jingmai'),
)
const jingmaiConnected = computed(() => Boolean(jingmaiAccount.value?.venderId))
const qianniuRestriction = computed(() => qianniuAccessMessage(runtime.snapshot.managed))
const platforms = computed(() =>
  catalog.map((item) => ({
    ...item,
    launcher: item.id === 'jd' && canOpenJingmai.value && !jingmaiAvailable.value,
    available:
      item.id === 'jd'
        ? jingmaiAvailable.value
        : !(item.id === 'qianniu' && qianniuRestriction.value) &&
          ['pdd-web', 'doudian-client', 'xianyu', 'qianniu'].includes(item.id) &&
          runtime.snapshot.capabilities.platforms.some((p) => p.id === item.id),
  })),
)
const simulatorAvailable = computed(() =>
  runtime.snapshot.capabilities.platforms.some((p) => p.id === SIM_PLATFORM_ID),
)
const isSim = computed(() => simulation.value && platform.value === SIM_PLATFORM_ID)
const selected = computed(() => platforms.value.find((item) => item.id === platform.value))
// 上游只允许拼多多不带店名；闲鱼必须由用户给一个可区分的名称。
const needsStoreName = computed(() => !simulation.value && platform.value === 'xianyu')
const canSubmit = computed(
  () =>
    runtime.available &&
    Boolean(runtime.snapshot.workspaceId) &&
    (!needsStoreName.value || Boolean(name.value.trim())) &&
    (platform.value !== 'qianniu' ||
      qianniuAccounts.value.some(
        (row) => row.serviceId === qianniuServiceId.value && row.online && row.nativeReady,
      )) &&
    (isJingmai.value
      ? jingmaiAvailable.value
      : (isSim.value && simulatorAvailable.value) || Boolean(selected.value?.available)),
)
const simNote = `${SIM_PLATFORM_LABEL}只在本机运行：没有真实平台登录、没有真实买家，消息只写在本机记录里，适合先演练回复流程。`
let draftVersion = 0
function reset() {
  draftVersion++
  name.value = ''
  platform.value = ''
  simulation.value = false
  createdId.value = ''
  task.error.value = ''
  task.message.value = ''
  qianniuAccounts.value = []
  qianniuServiceId.value = ''
  qianniuMessage.value = ''
  jingmaiStatus.value = undefined
  jingmaiAccount.value = undefined
  jingmaiMessage.value = ''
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
    !platforms.value.some((item) => item.id === id && (item.available || item.launcher))
  )
    return
  simulation.value = false
  platform.value = id
  task.error.value = ''
  task.message.value = ''
  jingmaiStatus.value = undefined
  jingmaiAccount.value = undefined
  jingmaiMessage.value = ''
}
function toggleSimulation() {
  if (task.pending.value || createdId.value) return
  simulation.value = !simulation.value
  platform.value = simulation.value ? SIM_PLATFORM_ID : ''
  task.error.value = ''
  task.message.value = ''
}
function close() {
  if (!task.pending.value) emit('update:modelValue', false)
}
async function connectQianniu() {
  const workspaceId = runtime.snapshot.workspaceId
  const version = draftVersion
  await task.run(async () => {
    const result = await runtime.run({ action: 'connect-qianniu' })
    if (workspaceId !== runtime.snapshot.workspaceId || version !== draftVersion) return
    qianniuAccounts.value = qianniuAccountsSchema.parse(result.data.accounts)
    qianniuMessage.value = result.message
    qianniuServiceId.value =
      qianniuAccounts.value.find((row) => row.online && row.nativeReady)?.serviceId || ''
  })
}
async function save() {
  if (!canSubmit.value || task.pending.value) return
  const version = draftVersion,
    workspace = runtime.snapshot.workspaceId,
    simulated = isSim.value,
    requiresName = simulated || needsStoreName.value
  const current = () => version === draftVersion && workspace === runtime.snapshot.workspaceId
  const ok = await task.run(async () => {
    if (simulated && !name.value.trim())
      throw new Error('本机模拟店铺需要一个名字，方便在会话列表里区分')
    if (needsStoreName.value && !name.value.trim())
      throw new Error('请填写闲鱼店铺名称，方便在店铺列表里区分')
    if (!createdId.value) {
      const result = await runtime.run({
        action: 'add-store',
        values: {
          platform: platformId.value,
          ...(requiresName ? { storeName: name.value.trim() } : {}),
          ...(platformId.value === 'qianniu' ? { serviceId: qianniuServiceId.value } : {}),
          ...(platformId.value === 'jingmai' && jingmaiAccount.value
            ? { venderId: jingmaiAccount.value.venderId }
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
    if (!simulated) {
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
      runtime.platformStoreId = createdId.value
    }
  })
  if (ok && current()) {
    // 添加已成功：先收起弹窗，再进入登录后的店铺设置，避免弹窗叠在设置页上。
    emit('update:modelValue', false)
    if (simulated) {
      setup.open(createdId.value)
    } else setup.queueAfterLogin(createdId.value)
  }
}
async function connectJingmai() {
  if (!jingmaiAvailable.value || !isJingmai.value || task.pending.value) return
  const version = draftVersion
  await task.run(async () => {
    jingmaiAccount.value = undefined
    jingmaiMessage.value = ''
    const result = await runtime.run({ action: 'connect-jingmai' })
    if (version !== draftVersion) return
    const data = jingmaiAccountResultSchema.parse(result.data)
    jingmaiAccount.value = data.accounts[0]
    jingmaiMessage.value = result.message || data.detail
  })
}
async function runJingmai(
  action: 'open-jingmai-client' | 'get-jingmai-client-status' | 'focus-jingmai-workbench',
) {
  if (!canOpenJingmai.value || !isJingmai.value) return
  const version = draftVersion
  // 窗口检查和切换使用本次系统状态，与店铺注册及登录引导独立。
  await task.run(async () => {
    jingmaiStatus.value = undefined
    try {
      const result = await runtime.run({ action })
      if (version !== draftVersion) return
      if (action !== 'open-jingmai-client') {
        jingmaiStatus.value = jingmaiClientStatusSchema.parse(result.data)
      }
      task.message.value = result.message
    } catch (error) {
      if (version === draftVersion) throw error
    }
  })
}
function submit() {
  if (!isJingmai.value) return save()
  if (!jingmaiAvailable.value) return runJingmai('open-jingmai-client')
  return jingmaiConnected.value ? save() : connectJingmai()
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
    <form class="add-platform-form" @submit.prevent="submit">
      <div class="add-platform-scroll">
        <div class="add-platform-guide">
          <strong>选择平台后，添加店铺即可进入登录。</strong>
          <div><span>网页：独立登录</span><span>客户端：在对应客户端完成登录</span></div>
        </div>
        <h3>平台选择</h3>
        <div class="add-platform-grid" role="group" aria-label="店铺平台选择">
          <button
            v-for="item in platforms"
            :key="item.id"
            type="button"
            :data-platform="item.id"
            :class="['add-platform-card', { selected: !simulation && platform === item.id }]"
            :aria-pressed="!simulation && platform === item.id"
            :disabled="
              !(item.available || item.launcher) || task.pending.value || Boolean(createdId)
            "
            @click="choose(item.id)"
          >
            <img :src="item.icon" alt="" /><span class="add-platform-name">{{ item.label }}</span>
            <span :class="['add-platform-mode', { client: item.mode === '客户端' }]">{{
              item.mode
            }}</span>
            <span
              :class="[
                'add-platform-status',
                { available: item.available, developing: item.id === 'qianniu' && !item.available },
              ]"
              >{{
                item.launcher
                  ? '客户端入口'
                  : item.available
                    ? '已开通'
                    : item.id === 'qianniu'
                      ? qianniuRestriction || '缺少千牛组件'
                      : '未开通'
              }}</span
            >
          </button>
        </div>
        <p v-if="platform === 'doudian-client'" class="add-platform-hint">
          将在抖店客户端完成登录；需已安装客户端并连接本机桥接，打开不代表已登录。
        </p>
        <p v-else-if="platform === 'xianyu'" class="add-platform-hint">
          将在主窗口内嵌闲鱼网页版（goofish.com/im）；请在该页面扫码登录，打开不代表已登录。
        </p>
        <p v-else-if="platform === 'jd'" class="add-platform-hint">
          使用本机京麦客户端：先登录京麦并打开咚咚接待。连接会读取店铺号、桥接 Web
          登录态，并把咚咚消息接入本店 AI。若京麦已在运行但未接入，连接会请求 Windows
          管理员权限并重启京麦（当前京麦窗口会关闭）；云朵客服占用 19995 时需先退出。
        </p>
        <div v-else-if="platform === 'qianniu'" class="runtime-form add-platform-nameform">
          <p>
            在千牛登录并打开接待中心后，读取客服账号。默认审核发送，添加后可右键店铺切换自动发送。
          </p>
          <el-button
            :loading="task.pending.value"
            :disabled="Boolean(createdId || qianniuRestriction)"
            @click="connectQianniu"
          >
            {{ qianniuAccounts.length ? '刷新千牛账号' : '连接千牛客户端' }}
          </el-button>
          <p v-if="qianniuMessage">{{ qianniuMessage }}</p>
          <label
            >客服账号<el-select
              v-model="qianniuServiceId"
              aria-label="千牛客服账号"
              :disabled="task.pending.value || Boolean(createdId)"
            >
              <el-option
                v-for="account in qianniuAccounts"
                :key="account.serviceId"
                :label="account.serviceId"
                :value="account.serviceId"
                :disabled="!account.online || !account.nativeReady"
              /> </el-select
          ></label>
        </div>
        <div v-if="needsStoreName" class="runtime-form add-platform-nameform">
          <label
            >店铺名称<el-input
              v-model="name"
              aria-label="店铺名称"
              maxlength="60"
              placeholder="必填，例如：我的闲鱼店"
              :disabled="task.pending.value || Boolean(createdId)"
          /></label>
        </div>
        <button
          v-if="simulatorAvailable"
          type="button"
          class="add-platform-simulator"
          aria-label="本机模拟店铺入口"
          :disabled="task.pending.value || Boolean(createdId)"
          @click="toggleSimulation"
        >
          {{ simulation ? '返回平台选择' : '本机模拟店铺（仅供演练）' }}
        </button>
        <div v-if="simulation" class="runtime-form add-platform-simform">
          <label
            >平台<el-select
              v-model="platform"
              aria-label="店铺平台"
              :disabled="task.pending.value || Boolean(createdId)"
              ><el-option :value="SIM_PLATFORM_ID" :label="SIM_PLATFORM_LABEL" /></el-select
          ></label>
          <label
            >店铺名称<el-input
              v-model="name"
              aria-label="店铺名称"
              maxlength="60"
              placeholder="必填，例如：本机演练店"
              :disabled="task.pending.value"
          /></label>
          <p>{{ simNote }}</p>
        </div>
      </div>
      <div class="add-platform-bottom">
        <section v-if="isJingmai" class="add-platform-jingmai" aria-label="京麦客户端状态">
          <dl class="add-platform-jingmai-windows" aria-live="polite">
            <div>
              <dt>京麦客户端</dt>
              <dd>{{ jingmaiStatus ? jingmaiWindowLabels[jingmaiStatus.client] : '待检查' }}</dd>
            </div>
            <div>
              <dt>咚咚接待</dt>
              <dd>{{ jingmaiStatus ? jingmaiWindowLabels[jingmaiStatus.workbench] : '待检查' }}</dd>
            </div>
          </dl>
          <div class="add-platform-jingmai-actions">
            <el-button
              size="small"
              :disabled="task.pending.value"
              @click="runJingmai('get-jingmai-client-status')"
              >刷新状态</el-button
            >
            <el-button
              size="small"
              :disabled="task.pending.value"
              @click="runJingmai('focus-jingmai-workbench')"
              >切到咚咚接待</el-button
            >
            <el-button
              size="small"
              :loading="task.pending.value"
              :disabled="!jingmaiAvailable || Boolean(createdId)"
              @click="connectJingmai"
              >{{ jingmaiConnected ? '重新连接京麦' : '连接京麦店铺' }}</el-button
            >
          </div>
          <p v-if="jingmaiAccount" class="add-platform-hint" role="status">
            已连接：{{ jingmaiAccount.shopName }}（店号 {{ jingmaiAccount.venderId }}）<template
              v-if="jingmaiAccount.waiterPin"
              >，客服 {{ jingmaiAccount.waiterPin }}</template
            >
          </p>
          <p v-else-if="jingmaiMessage" class="add-platform-hint" role="status">
            {{ jingmaiMessage }}
          </p>
          <p class="add-platform-hint">
            需要在京麦完成登录并打开咚咚接待；图片/视频发送暂未接入。
            <a href="https://jm-console.jd.com/" target="_blank" rel="noopener">京麦开放能力</a>
          </p>
          <p v-if="task.message.value" class="add-platform-hint" role="status">
            {{ task.message.value }}
          </p>
        </section>
        <el-alert
          v-if="task.error.value"
          :title="task.error.value"
          type="error"
          :closable="false"
        />
        <div class="add-platform-actions">
          <span class="add-platform-selection">{{
            isSim
              ? SIM_PLATFORM_LABEL
              : selected
                ? `${selected.label} · ${selected.mode}`
                : '请选择一个平台'
          }}</span
          ><span v-if="!isJingmai" class="add-platform-count">启动数 1</span
          ><el-button aria-label="取消添加店铺" :disabled="task.pending.value" @click="close"
            >取消</el-button
          ><el-button
            type="primary"
            native-type="submit"
            :loading="task.pending.value"
            :disabled="!(isJingmai ? jingmaiAvailable || canOpenJingmai : canSubmit)"
            >{{
              isJingmai
                ? !jingmaiAvailable
                  ? '打开京麦客户端'
                  : !jingmaiConnected
                    ? '连接京麦店铺'
                    : createdId
                      ? '重试打开'
                      : '添加店铺'
                : createdId && !isSim
                  ? '重试打开'
                  : '添加店铺'
            }}</el-button
          >
        </div>
      </div>
    </form>
  </el-dialog>
</template>
<style src="../add-platform.css"></style>
