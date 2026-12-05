<script setup lang="ts">
import { ref, useId } from 'vue'
import { startupAgreementDocuments as documents } from '@/shared/startup-agreement-text'
import supportQr from '@/UI/images/support-wecom.png'

const id = useId()
const selected = ref<(typeof documents)[number]>(documents[0])
</script>

<template>
  <div class="agreement-documents">
    <nav aria-label="协议文件">
      <button
        v-for="document in documents"
        :key="document.id"
        type="button"
        :aria-pressed="selected.id === document.id"
        :aria-controls="id"
        @click="selected = document"
      >
        {{ document.title }}
      </button>
    </nav>
    <div :id="id" :key="selected.id" class="agreement-document" tabindex="0">
      <section v-for="section in selected.sections" :key="section.title">
        <h2>{{ section.title }}</h2>
        <p>{{ section.text }}</p>
      </section>
      <details class="agreement-contact">
        <summary>查看企业微信客服</summary>
        <img :src="supportQr" alt="企业微信客服二维码" width="148" height="148" />
      </details>
    </div>
  </div>
</template>

<style scoped>
.agreement-documents {
  min-height: 0;
  display: flex;
  flex-direction: column;
}
nav {
  display: flex;
  gap: 8px;
  padding-bottom: 12px;
}
nav button {
  background: #fff;
  border: 1px solid #dce3ef;
  border-radius: 8px;
  color: #3e4c65;
  cursor: pointer;
  font: inherit;
  padding: 7px 16px;
}
nav button[aria-pressed='true'] {
  background: #edf2ff;
  border-color: #bfccf9;
  color: #2b49b9;
  font-weight: 600;
}
.agreement-document {
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  background: #f6f8fc;
  border: 1px solid #e1e6f1;
  border-radius: 12px;
  padding: 16px 18px;
  color: #344159;
}
section + section {
  margin-top: 15px;
}
.agreement-contact {
  margin-top: 15px;
}
.agreement-contact summary {
  color: #2b49b9;
  cursor: pointer;
}
.agreement-contact img {
  display: block;
  margin-top: 8px;
}
h2 {
  color: #172743;
  font-size: 14px;
  margin: 0 0 4px;
}
p {
  font-size: 13px;
  line-height: 1.7;
  margin: 0;
}
</style>
