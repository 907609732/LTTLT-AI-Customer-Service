<script setup lang="ts">
import { ref } from 'vue'
import { PRODUCT_NAME } from '@/shared/brand'
import supportQr from '@/UI/images/support-wecom.png'
import StartupAgreementDocuments from './StartupAgreementDocuments.vue'
withDefaults(defineProps<{ modelValue?: boolean }>(), { modelValue: false })
const emit = defineEmits<{ 'update:modelValue': [visible: boolean] }>()
const showAgreement = ref(false)
</script>
<template>
  <el-dialog
    :model-value="modelValue"
    :title="showAgreement ? '用户协议与隐私政策' : `${PRODUCT_NAME} · 联系方式`"
    :width="showAgreement ? 'min(680px, 94vw)' : '420px'"
    append-to-body
    align-center
    @update:model-value="emit('update:modelValue', $event)"
    @closed="showAgreement = false"
  >
    <StartupAgreementDocuments v-if="showAgreement" class="contact-agreement" />
    <div v-else class="contact-qr">
      <img :src="supportQr" alt="企业微信客服二维码" width="260" height="260" />
      <p>用微信扫码添加客服</p>
    </div>
    <template #footer>
      <el-button v-if="showAgreement" @click="showAgreement = false">返回联系方式</el-button>
      <el-button v-else text @click="showAgreement = true">用户协议与隐私政策</el-button>
      <el-button @click="emit('update:modelValue', false)">关闭</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.contact-agreement {
  max-height: 58vh;
}
.contact-qr {
  text-align: center;
}
.contact-qr img {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 0 auto;
}
.contact-qr p {
  margin: 8px 0 0;
}
</style>
