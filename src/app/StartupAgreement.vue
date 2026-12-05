<script setup lang="ts">
import { ref } from 'vue'
import { PRODUCT_NAME } from '@/shared/brand'
import { startupAgreementVersion } from '@/shared/contracts/startup-agreement'
import StartupAgreementDocuments from '@/shared/ui/StartupAgreementDocuments.vue'
import logo from '@/UI/images/lingtu-ai-icon.png'

const props = defineProps<{ decide: (version: string, accept: boolean) => Promise<void> }>()
const busy = ref(false)
const error = ref('')

async function choose(accept: boolean) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await props.decide(startupAgreementVersion, accept)
  } catch {
    error.value = accept ? '无法保存确认，请检查资料目录权限后重试。' : '请关闭窗口退出软件。'
    busy.value = false
  }
}
</script>

<template>
  <main class="startup-agreement">
    <header>
      <img :src="logo" alt="" width="42" height="42" />
      <span>{{ PRODUCT_NAME }}</span>
    </header>
    <h1>使用前请阅读</h1>
    <p class="intro">同意《用户协议》并确认已阅读《隐私政策》后，即可进入工作台。</p>
    <StartupAgreementDocuments class="documents" />
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <footer>
      <small>版本 {{ startupAgreementVersion }}</small>
      <button type="button" :disabled="busy" @click="choose(false)">不同意并退出</button>
      <button type="button" class="primary" :disabled="busy" @click="choose(true)">
        同意并继续
      </button>
    </footer>
  </main>
</template>

<style scoped>
.startup-agreement {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 22px clamp(18px, 5vw, 34px) 18px;
  color: #172743;
}
header,
footer {
  display: flex;
  align-items: center;
  gap: 12px;
}
header {
  font-weight: 650;
}
h1 {
  font-size: 26px;
  margin: 12px 0 5px;
}
.intro {
  margin: 0 0 16px;
  color: #50627f;
  font-size: 14px;
}
.documents {
  flex: 1;
}
footer {
  justify-content: flex-end;
  padding-top: 14px;
}
small {
  margin-right: auto;
  color: #50627f;
}
footer button {
  cursor: pointer;
  font: inherit;
  border: 1px solid #cdd7ea;
  border-radius: 8px;
  padding: 9px 15px;
  color: #293954;
  background: white;
}
footer button.primary {
  border-color: #3757d4;
  background: #3757d4;
  color: white;
  font-weight: 600;
}
footer button:disabled {
  opacity: 0.65;
  cursor: wait;
}
.error {
  color: #a02626;
  font-size: 13px;
  margin: 7px 0 0;
}
</style>
