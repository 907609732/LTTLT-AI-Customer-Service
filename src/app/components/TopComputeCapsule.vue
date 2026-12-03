<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import IconLightning from '@/UI/icons/IconLightning.vue'
import IconArrowDown from '@/UI/icons/IconArrowDown.vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useSidebarBalance } from '@/app/sidebar-footer'

/**
 * 顶栏算力胶囊（工作台与配置中心共用）。
 * 只读账号快照里已有的额度字段，没有的指标（如今日消耗、套餐名称）不编造；
 * 更细的账本走充值页。本机 Key 模式不读取托管算力。
 */
const emit = defineEmits<{ recharge: []; login: [] }>()
const runtime = useRuntimeStore()
const balance = useSidebarBalance()
const account = computed(() =>
  balance.value.canRecharge ? runtime.snapshot.managed.session.account : null,
)
const signedIn = computed(() => runtime.snapshot.managed.session.status === 'signed_in')
const open = defineModel<boolean>('open', { default: false })
watch(signedIn, () => {
  open.value = false
})
const root = ref<HTMLElement | null>(null)
const stateText = computed(() => {
  switch (balance.value.state) {
    case 'ready':
      return '已连接'
    case 'local':
      return '本机 Key'
    case 'login':
      return '需登录'
    case 'restart':
      return '待重启'
    case 'unknown':
      return '待核对'
    default:
      return '读取中'
  }
})
const tone = computed(() => {
  switch (balance.value.state) {
    case 'ready':
      return 'ok'
    case 'local':
      return 'muted'
    case 'loading':
      return 'idle'
    default:
      return 'warn'
  }
})
const sessionStatusText = computed(() => {
  switch (runtime.snapshot.managed.session.status) {
    case 'signed_in':
      return '已登录'
    case 'authorizing':
      return '授权中'
    case 'offline':
      return '离线'
    case 'expired':
      return '已过期'
    case 'disabled':
      return '已停用'
    default:
      return '未登录'
  }
})
const expiry = computed(() => {
  const expiresAt = account.value?.trial.expiresAt
  if (typeof expiresAt !== 'number' || expiresAt <= 0) return ''
  const date = new Date(expiresAt < 1e12 ? expiresAt * 1000 : expiresAt)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('zh-CN')
})
function num(value: number | undefined): string {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value.toLocaleString('zh-CN')
    : '—'
}
function onPointer(event: Event) {
  const target = event.target
  if (!(target instanceof Node) || !root.value) return
  if (!root.value.contains(target)) open.value = false
}
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') open.value = false
}
watch(open, (isOpen) => {
  if (isOpen) {
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKeydown)
  } else {
    document.removeEventListener('pointerdown', onPointer)
    document.removeEventListener('keydown', onKeydown)
  }
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onPointer)
  document.removeEventListener('keydown', onKeydown)
})
function act(action: 'login' | 'recharge') {
  open.value = false
  if (action === 'recharge') emit('recharge')
  else emit('login')
}
</script>

<template>
  <div ref="root" :class="['top-compute', { 'is-open': open }]" data-no-drag>
    <button
      type="button"
      class="top-compute-trigger"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :aria-label="signedIn ? '剩余算力与账号额度' : '未登录，点击登录'"
      @click="signedIn ? (open = !open) : act('login')"
    >
      <span class="top-compute-bolt" aria-hidden="true"
        ><el-icon><IconLightning /></el-icon
      ></span>
      <strong v-if="!signedIn" class="top-compute-value">未登录</strong>
      <template v-else>
        <span class="top-compute-label">剩余算力</span>
        <strong class="top-compute-value">{{ balance.label }}</strong>
        <span v-if="balance.balance !== null" class="top-compute-unit">点</span>
        <span :class="['top-compute-state', `is-${tone}`]">
          <i class="top-compute-dot" aria-hidden="true"></i>
          <span class="top-compute-state-text">{{ stateText }}</span>
        </span>
        <el-icon class="top-compute-chevron" aria-hidden="true"><IconArrowDown /></el-icon>
      </template>
    </button>
    <div v-if="open" class="top-compute-popover" role="dialog" aria-label="算力明细">
      <div class="top-compute-pop-head">
        <span>算力明细</span>
        <em>{{ account?.displayName || '未登录' }}</em>
      </div>
      <dl class="top-compute-rows">
        <div>
          <dt>可用次数</dt>
          <dd>{{ balance.label }}</dd>
        </div>
        <div>
          <dt>周期额度</dt>
          <dd>{{ num(account?.trial.limit) }}</dd>
        </div>
        <div>
          <dt>已消耗</dt>
          <dd>{{ num(account?.trial.used) }}</dd>
        </div>
        <div v-if="(account?.trial.reserved ?? 0) > 0">
          <dt>审批冻结</dt>
          <dd>{{ num(account?.trial.reserved) }}</dd>
        </div>
        <div>
          <dt>有效期至</dt>
          <dd>{{ expiry || '—' }}</dd>
        </div>
        <div>
          <dt>账号状态</dt>
          <dd>{{ sessionStatusText }}</dd>
        </div>
      </dl>
      <p class="top-compute-note">{{ balance.detail }}</p>
      <div class="top-compute-actions">
        <button type="button" class="top-compute-cta account-entry" @click="act('login')">
          {{ balance.state === 'login' ? '登录账号' : '账号设置' }}
        </button>
        <button
          v-if="balance.canRecharge"
          type="button"
          class="top-compute-cta"
          @click="act('recharge')"
        >
          去充值
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.top-compute {
  position: relative;
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
}
.top-compute-trigger {
  display: inline-flex;
  height: 36px;
  align-items: center;
  gap: 6px;
  padding: 0 10px 0 5px;
  border: 0;
  border-radius: 999px;
  background: #f5f7fa;
  color: #5b6b82;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  transition:
    background 0.18s ease,
    color 0.18s ease;
}
.top-compute-trigger:hover {
  background: #eef2f8;
  color: #2453e8;
}
.top-compute.is-open .top-compute-trigger {
  background: #e8f0fe;
  color: #2453e8;
}
.top-compute-bolt {
  display: inline-grid;
  width: 22px;
  height: 22px;
  flex: 0 0 22px;
  place-items: center;
  border-radius: 50%;
  background: #e8f0fe;
  color: #2b5aed;
  font-size: 13px;
}
.top-compute-label {
  color: inherit;
}
.top-compute-value {
  color: #2b5aed;
  font-size: 14px;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.2px;
}
.top-compute-unit {
  margin-left: -2px;
  color: #8b97a8;
  font-weight: 500;
}
.top-compute-state {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding-left: 2px;
  font-size: 11px;
  font-weight: 600;
}
.top-compute-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 6px;
  border-radius: 50%;
  background: currentColor;
}
.top-compute-state.is-ok {
  color: #10b981;
}
.top-compute-state.is-warn {
  color: #d98633;
}
.top-compute-state.is-idle,
.top-compute-state.is-muted {
  color: #8b97a8;
}
.top-compute-state.is-idle .top-compute-dot {
  animation: top-compute-pulse 1.6s ease-in-out infinite;
}
@keyframes top-compute-pulse {
  0%,
  100% {
    opacity: 0.35;
  }
  50% {
    opacity: 1;
  }
}
.top-compute-chevron {
  color: #9ca3af;
  font-size: 12px;
  transition: transform 0.2s ease;
}
.top-compute.is-open .top-compute-chevron {
  transform: rotate(180deg);
}
.top-compute-popover {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  z-index: 60;
  width: 276px;
  box-sizing: border-box;
  padding: 13px 14px 14px;
  border: 1px solid #e4e7ed;
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 14px 34px #1f2a441f;
  color: #1f2a44;
  cursor: default;
  text-align: left;
  user-select: text;
  -webkit-app-region: no-drag;
}
.top-compute-pop-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  color: #1f2a44;
  font-size: 12px;
  font-weight: 700;
}
.top-compute-pop-head em {
  overflow: hidden;
  max-width: 58%;
  color: #2b5aed;
  font-style: normal;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.top-compute-rows {
  display: grid;
  gap: 6px;
  margin: 10px 0 0;
}
.top-compute-rows > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.top-compute-rows dt {
  color: #8b97a8;
  font-size: 12px;
}
.top-compute-rows dd {
  margin: 0;
  color: #1f2a44;
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.top-compute-note {
  margin: 10px 0 0;
  padding-top: 9px;
  border-top: 1px dashed #e9edf4;
  color: #8b97a8;
  font-size: 11px;
  line-height: 1.5;
}
.top-compute-actions {
  gap: 8px;
  display: flex;
  margin-top: 10px;
}
.top-compute-cta {
  flex: 1 1 auto;
  height: 30px;
  border: 0;
  border-radius: 8px;
  background: #2b5aed;
  color: #fff;
  cursor: pointer;
  font-size: 12px;
  font-weight: 700;
  transition: background 0.18s ease;
}
.top-compute-cta:hover {
  background: #2453e8;
}
/* 窄窗口先收敛算力文字，优先保证导航与右侧操作可见。 */
@media (max-width: 1200px) {
  .top-compute-state-text {
    display: none;
  }
}
@media (max-width: 1100px) {
  .top-compute-unit {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .top-compute-trigger,
  .top-compute-chevron,
  .top-compute-cta {
    transition: none;
  }
  .top-compute-state.is-idle .top-compute-dot {
    animation: none;
  }
}
</style>
