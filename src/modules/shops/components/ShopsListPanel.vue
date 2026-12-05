<script setup lang="ts">
import AppActionButton from '@/shared/ui/AppActionButton.vue'
import { computed, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useRuntimeStore } from '@/shared/state/runtime'
import { useTask } from '@/shared/ui/use-task'
import type { LocalStore } from '@/shared/contracts/backend'
import { isMerchantWebPlatform } from '@/shared/contracts/merchant-web'
import { openKnowledgeManager } from '@/modules/knowledge'
import AddShopDialog from './AddShopDialog.vue'
import RemoveShopDialog from './RemoveShopDialog.vue'
import { useShopSetupStore } from '../setup-store'
import { platformBrand } from '@/shared/ui/platform-brand'

const setup = useShopSetupStore()
const runtime = useRuntimeStore(),
  router = useRouter(),
  task = useTask()
const platform = ref(''),
  group = ref(''),
  search = ref(''),
  status = ref('')
const page = ref(1),
  size = ref(10),
  adding = ref(false),
  removing = ref<LocalStore | null>(null)
const drafts = reactive<Record<string, string>>({})
const vFocusNote = {
  mounted(el: HTMLInputElement) {
    el.focus()
    el.select()
  },
}
const editingNote = ref('')
const noteDraft = ref('')
function editNote(shop: LocalStore) {
  editingNote.value = shop.id
  noteDraft.value = shop.note || ''
}
async function saveNote(shop: LocalStore) {
  const workspace = runtime.snapshot.workspaceId
  await task.run(async () => {
    const result = await runtime.run({
      action: 'set-store-note',
      storeId: shop.id,
      values: { note: noteDraft.value.trim() },
    })
    if (workspace === runtime.snapshot.workspaceId) {
      editingNote.value = ''
      task.message.value = result.message
    }
  })
}
const saved = ref('')
const savingStore = ref('')
const stores = computed(() => runtime.snapshot.stores)
const platforms = computed(() => [...new Set(stores.value.map((s) => s.platform))])
const groups = computed(() => [...new Set(stores.value.map((s) => s.group).filter(Boolean))])
const platformName = (id: string) =>
  runtime.snapshot.capabilities.platforms.find((p) => p.id === id)?.label || platformBrand(id).label
// 连接成功不能证明已登录；只有明确认证结果才显示登录状态。
function loginState(shop: LocalStore) {
  return shop.runtime.authenticated === true && shop.runtime.online
    ? 'yes'
    : shop.runtime.authenticated === false
      ? 'no'
      : 'unknown'
}
const logged = computed(() => stores.value.filter((s) => loginState(s) === 'yes').length)
const filtered = computed(() =>
  stores.value.filter(
    (s) =>
      (!platform.value || s.platform === platform.value) &&
      (!group.value || (group.value === '__none__' ? !s.group : s.group === group.value)) &&
      (!status.value || loginState(s) === status.value) &&
      `${s.storeName} ${s.platformStoreName || ''} ${s.group}`
        .toLocaleLowerCase()
        .includes(search.value.trim().toLocaleLowerCase()),
  ),
)
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / size.value)))
const rows = computed(() =>
  filtered.value.slice((page.value - 1) * size.value, page.value * size.value),
)
watch([platform, group, status, search, size], () => {
  page.value = 1
})
watch(pages, (value) => {
  page.value = Math.min(page.value, value)
})
watch(
  () => runtime.snapshot.workspaceId,
  () => {
    editingNote.value = ''
    noteDraft.value = ''
    Object.keys(drafts).forEach((key) => Reflect.deleteProperty(drafts, key))
    saved.value = ''
    page.value = 1
  },
)
function navigate(shop: LocalStore, panel: string) {
  runtime.selectedStoreId = shop.id
  if (panel === 'transfer' || panel === 'welcome') {
    setup.open(shop.id)
    setup.step = 3
    void router.push('/')
    return
  }
  void router.push({ path: '/shop/manage', query: { panel } })
}
function configureBasics(shop: LocalStore) {
  if (runtime.onboardingSupported) return connect(shop, true, true)
  runtime.selectedStoreId = shop.id
  setup.open(shop.id)
}
async function refresh() {
  await task.run(async () => {
    await runtime.refresh()
    if (runtime.error) throw new Error(runtime.error)
  })
}
async function saveGroup(shop: LocalStore) {
  const value = (drafts[shop.id] ?? shop.group).trim()
  if (value === shop.group) return
  const workspace = runtime.snapshot.workspaceId
  if (task.pending.value) return
  savingStore.value = shop.id
  await task.run(async () => {
    await runtime.run({ action: 'set-store-group', storeId: shop.id, values: { group: value } })
    if (workspace === runtime.snapshot.workspaceId) {
      Reflect.deleteProperty(drafts, shop.id)
      saved.value = shop.id
      task.message.value = '分组已保存'
    }
  })
  savingStore.value = ''
}
function changeDraft(shop: LocalStore, event: Event) {
  drafts[shop.id] = (event.target as HTMLInputElement).value
  saved.value = ''
}
async function connect(shop: LocalStore, continueGuide = false, basicSettings = false) {
  const workspace = runtime.snapshot.workspaceId,
    firstOpen = !shop.runtime.open
  await task.run(async () => {
    await runtime.run({ action: 'open-store', storeId: shop.id })
    if (workspace !== runtime.snapshot.workspaceId || !stores.value.some((s) => s.id === shop.id))
      return
    runtime.selectedStoreId = shop.id
    runtime.platformStoreId = isMerchantWebPlatform(shop.platform) ? '' : shop.id
    await router.push('/')
    // 模拟验收店仍走正常新店引导；真实店铺没有该标记。
    if (
      continueGuide &&
      router.currentRoute.value.path === '/' &&
      workspace === runtime.snapshot.workspaceId &&
      runtime.selectedStoreId === shop.id
    ) {
      if (basicSettings) setup.openBasicSettings(shop.id)
      else setup.resumeOnboarding(shop.id)
    } else if (firstOpen && shop.developerSimulation) setup.queueAfterLogin(shop.id)
  })
}
function closeRemove(visible: boolean) {
  if (!visible) removing.value = null
}
function removed(storeId: string, message: string) {
  if (runtime.platformStoreId === storeId) runtime.platformStoreId = ''
  task.message.value = message
  removing.value = null
}
function reset() {
  platform.value = ''
  group.value = ''
  search.value = ''
  status.value = ''
}
const reception = [
  { key: 'transfer', title: '转接人工' },
  { key: 'welcome', title: '进店欢迎' },
  { key: 'auto', title: '自动操作·全局' },
  { key: 'image', title: '图片识别' },
]
</script>

<template>
  <section class="shops-restored" data-v-ffbd3484="">
    <div class="page-head" data-v-ffbd3484="">
      <div>
        <h1>店铺与商品</h1>
        <p>登录店铺 → 管理商品知识 → 配置接待。支持商品知识维护和平台采集审核。</p>
      </div>
      <div class="page-head__acts">
        <AppActionButton
          :disabled="!runtime.available || task.pending.value"
          @click="adding = true"
        >
          添加店铺</AppActionButton
        ><button
          class="btn btn--ghost"
          :disabled="runtime.loading || task.pending.value"
          @click="refresh"
        >
          刷新
        </button>
      </div>
    </div>
    <p v-if="!runtime.available" role="status">浏览器仅提供界面预览，请在桌面版管理店铺。</p>
    <p v-if="task.error.value || runtime.error" class="list-error" role="alert">
      {{ task.error.value || runtime.error }}
    </p>
    <p v-if="task.message.value" role="status">{{ task.message.value }}</p>
    <div class="panel shops-panel" data-v-ffbd3484="">
      <div class="panel__bar shops-panel__bar" data-v-ffbd3484="">
        <div class="panel__title">
          店铺列表 <b>{{ stores.length }}</b
          ><span class="shop-stat"
            ><button
              :aria-pressed="status === 'yes'"
              @click="status = status === 'yes' ? '' : 'yes'"
            >
              已登录 {{ logged }}
            </button></span
          >
        </div>
        <div class="panel__tools">
          <select v-model="status" aria-label="登录状态筛选">
            <option value="">全部状态</option>
            <option value="yes">已登录</option>
            <option value="no">未登录</option>
            <option value="unknown">登录待确认</option>
          </select>
          <select v-model="platform" aria-label="平台筛选">
            <option value="">全部平台</option>
            <option v-for="id in platforms" :key="id" :value="id">{{ platformName(id) }}</option>
          </select>
          <select v-model="group" aria-label="分组筛选">
            <option value="">全部分组</option>
            <option value="__none__">未分组</option>
            <option v-for="name in groups" :key="name" :value="name">{{ name }}</option>
          </select>
          <input
            v-model="search"
            type="search"
            aria-label="搜索店铺"
            placeholder="搜索店名、备注、分组"
          />
        </div>
      </div>
      <datalist id="shop-group-options">
        <option v-for="name in groups" :key="name" :value="name" />
      </datalist>
      <div class="shops-list" :aria-busy="runtime.loading">
        <article v-for="shop in rows" :key="shop.id" class="shop-card" :data-store="shop.id">
          <div class="shop-card__lead">
            <img
              v-if="platformBrand(shop.platform).icon"
              class="store-platform"
              :src="platformBrand(shop.platform).icon"
              alt=""
            />
            <span v-else class="store-platform" aria-hidden="true">{{
              platformName(shop.platform).slice(0, 1)
            }}</span>
            <div class="store-identity">
              <div class="store-name">
                <strong
                  >{{ shop.storeName || '待识别店铺'
                  }}<span v-if="shop.note?.trim()" class="platform-name"
                    >（{{ shop.platformStoreName || '待识别店铺' }}）</span
                  ></strong
                >
                <button
                  class="note-edit"
                  type="button"
                  :aria-label="`编辑${shop.storeName}的备注`"
                  :disabled="!runtime.available || task.pending.value"
                  @click="editNote(shop)"
                >
                  备注
                </button>
                <input
                  :value="drafts[shop.id] ?? shop.group"
                  list="shop-group-options"
                  maxlength="20"
                  :aria-label="`${shop.storeName}分组`"
                  placeholder="分组"
                  :disabled="task.pending.value"
                  @input="changeDraft(shop, $event)"
                  @change="saveGroup(shop)"
                  @keydown.enter.prevent="saveGroup(shop)"
                />
              </div>
              <form
                v-if="editingNote === shop.id"
                class="note-form"
                @submit.prevent="saveNote(shop)"
              >
                <input
                  v-model="noteDraft"
                  v-focus-note
                  aria-label="店铺备注"
                  placeholder="输入备注名"
                  maxlength="200"
                  :disabled="task.pending.value"
                  @keydown.esc.prevent="editingNote = ''"
                />
                <button type="submit" :disabled="task.pending.value">保存</button>
                <button type="button" :disabled="task.pending.value" @click="editingNote = ''">
                  取消
                </button>
              </form>
              <small
                >{{ platformName(shop.platform) }} ·
                {{
                  loginState(shop) === 'yes'
                    ? '已登录'
                    : loginState(shop) === 'no'
                      ? '未登录'
                      : '登录待确认'
                }}
                · {{ shop.runtime.online ? '已连接' : '未连接' }}</small
              >
              <small
                v-if="drafts[shop.id] !== undefined && drafts[shop.id]?.trim() !== shop.group"
                >{{ savingStore === shop.id ? '保存中…' : '分组待保存，按 Enter 重试' }}</small
              ><small v-else-if="saved === shop.id">分组已保存</small>
              <small
                v-if="shop.runtime.lastError || shop.runtime.identityError"
                class="list-error"
                >{{ shop.runtime.lastError || shop.runtime.identityError }}</small
              >
            </div>
          </div>
          <div v-if="setup.hasPendingOnboarding(shop.id)">
            <AppActionButton
              class="guide-link"
              data-action="resume-onboarding"
              tone="warning"
              size="large"
              stretch
              :disabled="task.pending.value"
              :aria-label="shop.storeName + '，新手引导未完成，继续引导'"
              @click="connect(shop, true)"
            >
              新手引导未完成 · 继续引导 <span aria-hidden="true">›</span>
            </AppActionButton>
          </div>
          <div v-else class="shop-card__col">
            <div class="shop-card__col-hd"><b>接待配置</b><em>按店设置接待</em></div>
            <div class="shop-card__acts">
              <button class="chip" data-action="basic-settings" @click="configureBasics(shop)">
                基础设置
              </button>
              <button
                v-for="item in reception"
                :key="item.key"
                class="chip"
                :data-panel="item.key"
                @click="navigate(shop, item.key)"
              >
                {{ item.title }}
              </button>
            </div>
          </div>
          <div class="shop-card__col knowledge-col">
            <div class="shop-card__col-hd"><b>知识库</b><em>本机资料</em></div>
            <div class="shop-card__acts">
              <button
                class="chip"
                data-panel="goods"
                @click="task.run(() => openKnowledgeManager(shop.id))"
              >
                查看知识库</button
              ><button class="chip" :disabled="task.pending.value" @click="connect(shop)">
                {{ loginState(shop) === 'yes' ? '打开店铺' : '登录 / 检查连接' }}
              </button>
            </div>
          </div>
          <button class="shop-card__del" :disabled="task.pending.value" @click="removing = shop">
            移除
          </button>
        </article>
        <div v-if="!rows.length" class="shops-empty">
          <template v-if="runtime.loading">正在读取店铺…</template
          ><template v-else-if="!stores.length">尚未添加店铺，请先添加并登录店铺。</template
          ><template v-else
            >没有符合筛选条件的店铺 <button @click="reset">清空筛选</button></template
          >
        </div>
      </div>
      <div class="list-pager">
        <div>
          共 {{ filtered.length }} 家店铺
          <select v-model.number="size" aria-label="每页数量">
            <option v-for="n in [5, 10, 20, 50]" :key="n" :value="n">{{ n }} 条/页</option>
          </select>
        </div>
        <div class="pager-actions">
          <button aria-label="上一页" :disabled="page <= 1" @click="page--">上一页</button
          ><span>{{ page }} / {{ pages }}</span
          ><button aria-label="下一页" :disabled="page >= pages" @click="page++">下一页</button>
        </div>
      </div>
    </div>
    <AddShopDialog v-model="adding" />
    <RemoveShopDialog
      :model-value="Boolean(removing)"
      :shop="removing"
      @update:model-value="closeRemove"
      @done="removed"
    />
  </section>
</template>

<style scoped>
.shops-restored {
  padding: 20px 24px;
  color: #1f2329;
  height: 100%;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  min-height: 0;
}
.shops-restored .page-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  margin: 0 0 16px;
}
.shops-restored h1 {
  font-size: 18px;
  font-weight: 600;
  color: #1f2329;
  margin: 0 0 4px;
  letter-spacing: -0.01em;
}
.shops-restored p,
.shops-restored small {
  color: #646a73;
  font-size: 13px;
  margin: 0;
}
.shops-restored p[role='status'] {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: 6px;
  background: #f0f7ff;
  border: 1px solid #d0e2ff;
  color: #1e40af;
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.shops-restored .page-head__acts {
  display: flex;
  gap: 8px;
  align-items: center;
}
.shops-restored button,
.shops-restored select,
.shops-restored input {
  font: inherit;
}
.shops-restored button {
  cursor: pointer;
  white-space: nowrap;
}
.shops-restored button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.shops-restored button:focus-visible,
.shops-restored input:focus-visible,
.shops-restored select:focus-visible {
  outline: 2px solid #3366ff;
  outline-offset: 1px;
}
.shops-restored .page-head__acts .btn {
  height: 32px;
  padding: 0 14px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s ease;
}
.shops-restored .page-head__acts .btn:not(.btn--ghost) {
  background: #3366ff;
  border: 1px solid #3366ff;
  color: #fff;
}
.shops-restored .page-head__acts .btn:not(.btn--ghost):hover:not(:disabled) {
  background: #2453e8;
  border-color: #2453e8;
}
.shops-restored .page-head__acts .btn--ghost {
  background: #fff;
  border: 1px solid #dcdfe6;
  color: #606266;
}
.shops-restored .page-head__acts .btn--ghost:hover:not(:disabled) {
  border-color: #c6e2ff;
  color: #3366ff;
  background: #ecf5ff;
}
.shops-restored .shops-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid #e4e7ed;
  border-radius: 8px;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.02);
  overflow: hidden;
}
.shops-restored .shops-panel__bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 10px 16px;
  background: #fafbfc;
  border-bottom: 1px solid #ebeef5;
}
.shops-restored .panel__title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  font-weight: 600;
  color: #1f2329;
}
.shops-restored .panel__title > b {
  color: #606266;
  background: #f0f2f5;
  border-radius: 10px;
  padding: 1px 8px;
  font-size: 12px;
  font-weight: 600;
}
.shops-restored .shop-stat button {
  color: #15803d;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 12px;
  font-weight: 500;
}
.shops-restored .shop-stat button[aria-pressed='true'] {
  background: #dcfce7;
  border-color: #86efac;
}
.shops-restored .panel__tools {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
}
.shops-restored .panel__tools select {
  height: 32px;
  border: 1px solid #dcdfe6;
  border-radius: 6px;
  background: #fff;
  color: #606266;
  padding: 0 8px;
  font-size: 13px;
  outline: none;
}
.shops-restored .panel__tools select:focus {
  border-color: #3366ff;
  box-shadow: 0 0 0 2px rgba(51, 102, 255, 0.12);
}
.shops-restored .panel__tools input {
  height: 32px;
  width: 180px;
  min-width: 0;
  border: 1px solid #dcdfe6;
  border-radius: 6px;
  background: #fff;
  color: #606266;
  padding: 0 10px;
  font-size: 13px;
  outline: none;
}
.shops-restored .panel__tools input:focus {
  border-color: #3366ff;
  box-shadow: 0 0 0 2px rgba(51, 102, 255, 0.12);
}
.shops-restored .shops-list {
  flex: 1;
  min-height: 180px;
  overflow: auto;
  padding: 10px 16px;
}
.shops-restored .shop-card {
  display: grid;
  grid-template-columns: minmax(210px, 0.9fr) minmax(480px, 2fr) minmax(210px, 0.85fr) auto;
  gap: 12px;
  align-items: center;
  margin-bottom: 8px;
  padding: 10px 12px;
  border: 1px solid #ebeef5;
  border-radius: 6px;
  background: #fff;
  transition: all 0.15s ease;
}
.shops-restored .shop-card:hover {
  border-color: #c6e2ff;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.04);
}
.shops-restored .shop-card__lead {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.store-platform {
  background: #f2f3f5;
  color: #3366ff;
  border-radius: 6px;
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  font-weight: 600;
}
.store-identity {
  min-width: 0;
}
.store-name {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 14px;
}
.platform-name {
  color: #667085;
  font-weight: 400;
  font-size: 12px;
}
.note-edit,
.note-form button {
  color: #315ebc;
  background: transparent;
  border: 0;
  cursor: pointer;
}
.note-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-top: 5px;
}
.note-form input {
  min-width: 0;
  width: 9em;
  padding: 4px 6px;
  border: 1px solid #bac8db;
  border-radius: 4px;
}
.store-name strong {
  overflow-wrap: anywhere;
  color: #1f2329;
}
.shops-restored .store-name input {
  width: 70px;
  padding: 2px 6px;
  font-size: 12px;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
}
.shops-restored small {
  display: block;
  margin-top: 4px;
  color: #8f959e;
  overflow-wrap: anywhere;
}
.shops-restored .shop-card__col {
  border: 1px solid #ebeef5;
  border-radius: 6px;
  padding: 6px 10px;
  background: #fafbfc;
  min-width: 0;
}
.shops-restored .shop-card__col-hd {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  margin-bottom: 6px;
}
.shops-restored .shop-card__col-hd b {
  color: #1f2329;
}
.shops-restored em {
  color: #8f959e;
  font-size: 11px;
  font-style: normal;
}
.shops-restored .shop-card__acts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.shops-restored .chip {
  font-size: 12px;
  font-weight: 500;
  color: #606266;
  padding: 3px 10px;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  background: #fff;
  transition: all 0.15s ease;
}
.shops-restored .chip:hover:not(:disabled) {
  color: #3366ff;
  border-color: #b3d8ff;
  background: #ecf5ff;
}
.shops-restored .shop-card__del {
  border: 0;
  background: transparent;
  color: #909399;
  padding: 4px 8px;
  font-size: 12px;
  border-radius: 4px;
  transition: all 0.15s ease;
}
.shops-restored .shop-card__del:hover:not(:disabled) {
  color: #f56c6c;
  background: #fef0f0;
}
.shops-restored .shops-empty {
  padding: 64px 16px;
  text-align: center;
  color: #8f959e;
  font-size: 13px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.shops-restored .shops-empty button {
  margin-left: 6px;
  color: #3366ff;
  border: none;
  background: none;
  text-decoration: underline;
  cursor: pointer;
  padding: 0;
}
.shops-restored .list-pager {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  border-top: 1px solid #ebeef5;
  background: #fafbfc;
  font-size: 12px;
  color: #8f959e;
}
.shops-restored .list-pager select {
  height: 28px;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  background: #fff;
  color: #606266;
  padding: 0 6px;
  font-size: 12px;
  margin-left: 6px;
}
.pager-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pager-actions button {
  height: 28px;
  padding: 0 10px;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  background: #fff;
  color: #606266;
  font-size: 12px;
  transition: all 0.15s ease;
}
.pager-actions button:hover:not(:disabled) {
  color: #3366ff;
  border-color: #b3d8ff;
  background: #ecf5ff;
}
.shops-restored .list-error {
  color: #c43c3c;
  margin-bottom: 8px;
}
@media (max-width: 1250px) {
  .shops-restored .shop-card {
    grid-template-columns: minmax(170px, 1fr) minmax(320px, 2fr);
  }
  .knowledge-col {
    grid-column: 2;
  }
  .shops-restored .shop-card__del {
    grid-column: 1;
    grid-row: 2;
    justify-self: start;
  }
}
@media (max-width: 1000px) {
  .shops-restored {
    padding: 20px 12px;
    overflow: auto;
  }
  .shops-restored .shop-card {
    grid-template-columns: 1fr;
  }
  .knowledge-col,
  .shops-restored .shop-card__del {
    grid-column: auto;
    grid-row: auto;
  }
  .shops-restored .shops-panel {
    flex: none;
    min-height: 500px;
  }
  .shops-restored .page-head {
    flex-wrap: wrap;
  }
  .shops-restored .list-pager {
    flex-wrap: wrap;
  }
}
</style>
