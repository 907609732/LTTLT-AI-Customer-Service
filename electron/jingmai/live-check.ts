import { cookieMapOf, readJingmaiCookies } from './cookies'
import { JingmaiService } from './service'
import { findJingmaiShop, queryJingmaiProducts } from './sff'
import { jingmaiLoginState, workbenchProcessIds } from './workbench'

/**
 * 京麦实机验收：只打印店铺身份、登录桥接事实和商品查询状态，绝不打印 Cookie 值。
 * 用法：npm run verify:jingmai-live [-- --launch --products --cookies --shop --state]
 * 前提：京麦已登录；--launch 会通过本机 Inject/JmMsg 启动客户端。
 */
async function main(): Promise<number> {
  const args = new Set(process.argv.slice(2))
  if (args.has('--state')) {
    const [login, workbenches] = await Promise.all([jingmaiLoginState(), workbenchProcessIds()])
    console.log(JSON.stringify({ loginState: login, workbenchPids: workbenches }, null, 2))
    return login === 'logged-in' ? 0 : 1
  }
  if (args.has('--cookies') || args.has('--shop')) {
    // 只验证 CEF 库定位、DPAPI 主密钥和 AES-GCM 解密，不启动端口、不连接京麦。
    const snapshot = await readJingmaiCookies()
    if (!args.has('--shop')) {
      console.log(
        JSON.stringify(
          {
            cookies: {
              names: snapshot.names,
              profiles: snapshot.profiles,
              error: snapshot.error,
              errors: snapshot.errors,
            },
          },
          null,
          2,
        ),
      )
      return snapshot.names.length ? 0 : 1
    }
    if (!snapshot.cookies.length) {
      console.log(
        JSON.stringify(
          {
            cookies: { names: snapshot.names, profiles: snapshot.profiles },
            shop: { ok: false, error: snapshot.error, errors: snapshot.errors },
          },
          null,
          2,
        ),
      )
      return 1
    }
    const cookieMap = cookieMapOf(snapshot.cookies)
    const shop = await findJingmaiShop(cookieMap, { projectDir: process.cwd() })
    console.log(
      JSON.stringify(
        {
          cookies: { names: snapshot.names, profiles: snapshot.profiles },
          shop: {
            ok: shop.ok,
            code: shop.code,
            error: shop.error,
            venderId: shop.account?.venderId ?? '',
            shopName: shop.account?.shopName ?? '',
            shopKind: shop.account?.shopKind ?? 'unknown',
          },
        },
        null,
        2,
      ),
    )
    if (shop.ok && args.has('--products')) {
      const products = await queryJingmaiProducts(cookieMap, {
        size: 3,
        projectDir: process.cwd(),
      })
      console.log(
        JSON.stringify(
          {
            products: {
              ok: products.ok,
              total: products.total,
              rows: products.rows.map((row) => ({ productId: row.productId, name: row.name })),
              code: products.code,
              error: products.error,
            },
          },
          null,
          2,
        ),
      )
    }
    return shop.ok ? 0 : 1
  }
  const service = new JingmaiService({
    projectDir: process.cwd(),
    dataDir: process.cwd(),
    logger: {
      debug() {},
      info: (message) => console.log(`[京麦] ${message}`),
      warn: (message) => console.warn(`[京麦] ${message}`),
      error: (message) => console.error(`[京麦] ${message}`),
    },
  })
  try {
    const components = await service.componentStatus()
    console.log(
      JSON.stringify(
        {
          components: {
            available: components.available,
            injector: components.injector,
            dll: components.dll,
            installed: components.installed,
            versions: components.versions,
            hashesMatch: components.hashesMatch,
          },
        },
        null,
        2,
      ),
    )
    const connected = await service.connect({
      launch: args.has('--launch'),
      restart: args.has('--restart'),
    })
    console.log(
      JSON.stringify(
        {
          connected: {
            ok: connected.ok,
            authenticated: connected.authenticated,
            processId: connected.processId,
            venderId: connected.venderId,
            shopName: connected.shopName,
            waiterPin: connected.waiterPin,
            bridged: connected.bridged,
            cookieNames: connected.cookieNames,
            detail: connected.detail,
          },
        },
        null,
        2,
      ),
    )
    if (connected.ok && args.has('--products')) {
      const products = await service.products({ size: 3 })
      console.log(
        JSON.stringify(
          {
            products: {
              ok: products.ok,
              total: products.total,
              rows: products.rows.map((row) => ({ productId: row.productId, name: row.name })),
              code: products.code,
              error: products.error,
            },
          },
          null,
          2,
        ),
      )
    }
    return connected.ok ? 0 : 1
  } finally {
    await service.dispose()
  }
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    console.error(`京麦实机验收失败：${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  },
)
