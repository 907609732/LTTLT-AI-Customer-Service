<script setup lang="ts">
defineOptions({ name: 'KnowledgeOrganizeResult' })

// 商品知识库整理结果视图：只展示/编辑整理稿和审核状态，业务请求由父组件通过事件处理。
defineProps<{
  text: string
  approved: boolean
  hasResult: boolean
  saving: boolean
  approving: boolean
  dirty: boolean
  readOnly?: boolean
  error?: string
  notice?: string
}>()

const emit = defineEmits<{
  'update:text': [text: string]
  dirty: []
  save: []
  'toggle-approval': []
  close: []
}>()

function onInput(event: Event) {
  emit('update:text', (event.target as HTMLTextAreaElement).value)
  emit('dirty')
}
</script>

<template>
  <section class="xlian" aria-label="商品知识库整理结果">
    <header>
      <div>
        <h3>商品知识库整理结果</h3>
        <p>AI 生成；未通过审核前不进入接待知识。修改后先保存，再通过审核发布。</p>
      </div>
      <div class="xlian-actions">
        <button
          :disabled="!dirty || saving || approving || approved || readOnly"
          :title="
            approved
              ? '已通过审核；如需修改正文，请先撤回审核。'
              : '保存当前正文为人工修改；AI原稿保留，通过审核后才发布。'
          "
          @click="emit('save')"
        >
          {{ saving ? '保存中…' : '保存修改' }}
        </button>
        <button
          class="primary"
          :disabled="approving || saving || readOnly || !hasResult || dirty"
          :title="
            dirty
              ? '请先保存修改，再通过审核。'
              : approved
                ? '撤回本次整理发布的正式包；商品不会回退使用旧知识。'
                : '把当前整理稿通过审核并发布为该商品正式知识（程序结构/来源校验，本次人工确认）；发布后接待与试问按它回答。'
          "
          @click="emit('toggle-approval')"
        >
          {{ approved ? '撤回审核' : '通过审核' }}
        </button>
        <button @click="emit('close')">返回知识包</button>
      </div>
    </header>
    <p v-if="error" role="alert" class="xlian-error">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="approved" role="status" class="xlian-state">
      已通过审核并发布为正式商品知识；接待与试问按该正式包回答。如需修改正文，请先撤回审核。
    </p>
    <p v-else class="xlian-state">
      尚未通过审核：接待与试问不会使用这份整理稿；修改后先点“保存修改”，再点“通过审核”发布为正式知识。
    </p>
    <textarea
      :value="text"
      class="xlian-text"
      aria-label="AI整理的商品知识库"
      spellcheck="false"
      :disabled="approved || saving || approving || readOnly"
      @input="onInput"
    />
  </section>
</template>

<style scoped>
.xlian {
  overflow-wrap: anywhere;
}
header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
h3 {
  margin: 8px 0;
}
.xlian-actions {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  align-items: center;
}
.xlian-state {
  color: #4a5670;
}
.xlian-error {
  color: #a52c27;
}
button {
  font: inherit;
  padding: 6px 10px;
  cursor: pointer;
}
button:disabled {
  cursor: default;
  opacity: 0.5;
}
.xlian-text {
  display: block;
  width: 100%;
  min-height: 60vh;
  box-sizing: border-box;
  resize: vertical;
  line-height: 1.7;
  font-family: inherit;
  margin-top: 5px;
  padding: 8px;
}
</style>
