<script setup lang="ts">
import { computed, ref } from 'vue'
import { Picture, ChatDotRound } from '@element-plus/icons-vue'
import { createVisionModelService, LoginDialog, VisionModelSettings } from '@/modules/settings'
import { useRuntimeStore } from '@/shared/state/runtime'

const props = defineProps<{
  storeId: string
  enabled: boolean
  busy: boolean
  conflict: boolean
}>()
const emit = defineEmits<{
  'update:enabled': [value: boolean]
  save: []
  reload: []
  training: []
}>()
const runtime = useRuntimeStore()
const editReplyModel = ref(false)
const capability = computed(() => runtime.snapshot.capabilities.vision)
const local = computed(() => runtime.snapshot.managed.active.mode === 'local')
const visionService = computed(() =>
  runtime.available && local.value
    ? createVisionModelService((cmd) => runtime.run(cmd))
    : undefined,
)
const changed = computed(
  () => props.enabled !== (runtime.snapshot.visionByStore[props.storeId]?.enabled ?? true),
)
</script>

<template>
  <div class="image-settings">
    <section v-if="storeId" class="vision-card" aria-label="买家发图">
      <header class="card-head">
        <div class="card-icon">
          <el-icon><Picture /></el-icon>
        </div>
        <div>
          <h2>买家发图</h2>
          <p>开启后，AI 回复时会参考买家发来的图片。</p>
        </div>
        <el-switch
          class="store-switch"
          :model-value="enabled"
          aria-label="启用本店图片识别"
          :disabled="busy || conflict || (!capability.supported && !enabled)"
          @update:model-value="emit('update:enabled', Boolean($event))"
        />
      </header>
      <dl class="model-facts">
        <div>
          <dt>接待模型</dt>
          <dd>{{ local ? capability.model || '待配置' : '官方托管' }}</dd>
          <el-button
            v-if="local && runtime.snapshot.managed.session.status !== 'signed_in'"
            link
            type="primary"
            @click="editReplyModel = true"
            >配置共用接待模型</el-button
          >
        </div>
        <div v-if="capability.maxImages > 0">
          <dt>每轮识别上限</dt>
          <dd>{{ capability.maxImages }} 张图片</dd>
        </div>
      </dl>
      <el-alert
        v-if="!capability.supported"
        type="info"
        :closable="false"
        :title="capability.reason"
      />
      <el-alert
        v-if="conflict"
        type="warning"
        :closable="false"
        title="识图配置已更新，请载入最新配置后再保存。"
      />
      <footer class="card-actions">
        <el-button
          type="primary"
          :loading="busy"
          :disabled="!runtime.available || conflict || !changed"
          @click="emit('save')"
          >保存店铺设置</el-button
        >
        <el-button :disabled="busy" @click="emit('reload')">载入最新配置</el-button>
        <span v-if="changed && !conflict" role="status">有未保存修改</span>
      </footer>
    </section>

    <LoginDialog v-if="local && editReplyModel" v-model="editReplyModel" initial-api />
    <VisionModelSettings
      v-if="local"
      :key="
        JSON.stringify([runtime.snapshot.workspaceId, runtime.snapshot.managed.active.apiOrigin])
      "
      :service="visionService"
    />
    <section v-if="storeId" class="training-row" aria-label="试用图片识别">
      <div class="card-icon training-icon">
        <el-icon><ChatDotRound /></el-icon>
      </div>
      <div>
        <h3>试用图片识别</h3>
        <p>在本店训练场用一张图片模拟买家提问，查看实际回复。</p>
      </div>
      <el-button :disabled="busy" @click="emit('training')">到知识库训练场测试识图</el-button>
    </section>
  </div>
</template>

<style scoped>
.image-settings {
  display: grid;
  gap: 14px;
  width: 100%;
  max-width: 900px;
}
.vision-card,
.training-row {
  box-sizing: border-box;
  border: 1px solid var(--el-border-color-light);
  border-radius: 12px;
  padding: 20px;
  background: var(--el-bg-color);
}
.card-head,
.training-row {
  display: flex;
  align-items: center;
  gap: 14px;
}
.card-icon {
  display: grid;
  place-items: center;
  flex: 0 0 40px;
  height: 40px;
  border-radius: 10px;
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  font-size: 21px;
}
.image-settings h2,
.image-settings h3 {
  margin: 0;
  font-size: 16px;
  line-height: 1.5;
}
.image-settings p {
  margin: 3px 0 0;
  font-size: 13px;
  line-height: 1.5;
}
.store-switch,
.training-row > button {
  margin-left: auto;
  flex-shrink: 0;
}
.model-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 14px 44px;
  padding: 12px 16px;
  margin: 16px 0;
  background: var(--el-fill-color-light);
  border-radius: 8px;
}
.model-facts dt,
.card-actions span {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.model-facts dd {
  margin: 3px 0 0;
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.card-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.training-icon {
  background: var(--el-color-success-light-9);
  color: var(--el-color-success-dark-2);
}
@media (max-width: 700px) {
  .vision-card,
  .training-row {
    padding: 14px;
  }
  .training-row {
    flex-wrap: wrap;
  }
  .training-row > div:nth-child(2) {
    flex: 1;
    min-width: 140px;
  }
  .training-row > button {
    margin-left: 0;
  }
}
</style>
