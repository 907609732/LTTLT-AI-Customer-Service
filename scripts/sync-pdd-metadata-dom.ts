import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

// Python内嵌浏览器表达式只来自本工程TS读取器；同步并记录双哈希，避免两端悄悄分叉。
const root = fileURLToPath(new URL('../', import.meta.url))
const source = path.join(root, 'electron/pdd-product-metadata.ts')
const target = path.join(root, 'docs/product-import-rewrite/pdd_collect_products.py')
const manifest = path.join(root, 'docs/product-import-rewrite/metadata-dom-source.json')
const compiled = path.join(root, '.local/artifacts/pdd-metadata-dom/reader.cjs')
await build({
  entryPoints: [source],
  outfile: compiled,
  bundle: true,
  platform: 'node',
  format: 'cjs',
})
const reader = createRequire(import.meta.url)(compiled) as {
  readPddProductMetadataDom: (...args: unknown[]) => unknown
}
const expression = reader.readPddProductMetadataDom.toString()
const original = fs.readFileSync(target, 'utf8')
if (!/^METADATA_DOM = .*$/m.test(original)) throw Error('Python读取器缺少唯一同步标记')
const next = original.replace(
  /^METADATA_DOM = .*$/m,
  () => `METADATA_DOM = ${JSON.stringify(expression)}`,
)
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const provenance =
  JSON.stringify(
    {
      source: 'electron/pdd-product-metadata.ts',
      function: 'readPddProductMetadataDom',
      target: 'docs/product-import-rewrite/pdd_collect_products.py:METADATA_DOM',
      source_sha256: sha256(fs.readFileSync(source)),
      expression_sha256: sha256(expression),
    },
    null,
    2,
  ) + '\n'
if (process.argv.includes('--check')) {
  if (
    next !== original ||
    !fs.existsSync(manifest) ||
    fs.readFileSync(manifest, 'utf8') !== provenance
  )
    throw Error('商品文字DOM表达式或来源清单不同步，请运行 node scripts/sync-pdd-metadata-dom.ts')
  console.log('商品文字DOM表达式与固定来源清单一致')
} else {
  fs.writeFileSync(target, next)
  fs.writeFileSync(manifest, provenance)
  console.log('已同步Python商品文字DOM表达式和来源清单')
}
