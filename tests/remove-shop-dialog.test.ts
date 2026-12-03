import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { ElMessageBox } from 'element-plus'
import { expect, it, vi } from 'vitest'
import RemoveShopDialog from '@/modules/shops/components/RemoveShopDialog.vue'
import { useRuntimeStore } from '@/shared/state/runtime'
import { storeSchema } from '@/shared/contracts/backend'

it.each([false, true])('彻底删除确认在移除遮罩内（确认=%s）', async (confirm) => {
  const pinia = createPinia()
  const runtime = useRuntimeStore(pinia)
  runtime.available = true
  const run = vi
    .spyOn(runtime, 'run')
    .mockResolvedValue({ status: 'ok', message: '已移除', data: {} })
  const shop = storeSchema.parse({
    id: 'fixture',
    storeName: '样例店',
    platform: 'pdd-web',
    group: '',
    aiEnabled: false,
    runtime: { open: false, online: false },
  })
  const wrapper = mount(RemoveShopDialog, {
    attachTo: document.body,
    props: { modelValue: true, shop },
    global: { plugins: [pinia] },
  })
  try {
    await wrapper.get('input').setValue(true)
    await wrapper.get('.remove-shop-danger').trigger('click')
    await flushPromises()
    expect(run).not.toHaveBeenCalled()
    const button = confirm ? '.el-button--primary' : 'button:not(.el-button--primary)'
    await wrapper.get('.remove-shop-backdrop .el-message-box__btns ' + button).trigger('click')
    await flushPromises()
    if (confirm) {
      expect(run).toHaveBeenCalledTimes(1)
      expect(run).toHaveBeenCalledWith({
        action: 'remove-store',
        storeId: shop.id,
        values: { confirmed: true, purge: true },
      })
    } else {
      expect(run).not.toHaveBeenCalled()
    }
  } finally {
    ElMessageBox.close()
    wrapper.unmount()
  }
})
