import { z } from 'zod'

export const JINGMAI_PLATFORM_ID = 'jingmai'
export const JINGMAI_PLATFORM_NAME = '京麦客户端'

export const jingmaiWindowStateSchema = z.enum([
  'not-running',
  'running',
  'window-open',
  'multiple-windows',
  'unverified',
])

// Windows UI state carries no login or shop identity information.
export const jingmaiClientStatusSchema = z
  .object({ client: jingmaiWindowStateSchema, workbench: jingmaiWindowStateSchema })
  .strict()
export type JingmaiClientStatus = z.infer<typeof jingmaiClientStatusSchema>

/** 连接京麦后的店铺身份；店号是消息路由键，客服 pin 用于发送前身份校验。 */
export const jingmaiShopSchema = z.object({
  venderId: z.string().max(100),
  shopName: z.string().max(60),
  waiterPin: z.string().max(100).default(''),
})
export type JingmaiShop = z.infer<typeof jingmaiShopSchema>

export const jingmaiConnectResultSchema = z.object({
  authenticated: z.boolean(),
  venderId: z.string().max(100).default(''),
  shopName: z.string().max(60).default(''),
  waiterPin: z.string().max(100).default(''),
  processId: z.number().int().nonnegative().default(0),
  bridged: z.boolean().default(false),
  detail: z.string().max(300).default(''),
})
export type JingmaiConnectResult = z.infer<typeof jingmaiConnectResultSchema>

/** 添加店铺时只返回可展示的登录/桥接事实，不返回 Cookie 值。 */
export const jingmaiAccountResultSchema = z.object({
  accounts: z.array(jingmaiShopSchema).max(20),
  authenticated: z.boolean(),
  bridged: z.boolean(),
  detail: z.string().max(300),
  receiver: z
    .object({
      listening: z.boolean(),
      processIds: z.array(z.number().int().nonnegative()).max(20),
      lastMessageAt: z.number().nonnegative(),
    })
    .optional(),
})
export type JingmaiAccountResult = z.infer<typeof jingmaiAccountResultSchema>
