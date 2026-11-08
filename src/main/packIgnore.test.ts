import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

test('打包排除本地数据、证书和密钥文件名', () => {
  const raw = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { packExcluded } from './scripts/pack-ignore.mjs'
    console.log(JSON.stringify({
      data: packExcluded('/lot-data.json'),
      home: packExcluded('/Users/me/Library/Application Support/Lot/lot-data.json'),
      key: packExcluded('/tmp/lot-tls.key'),
      cert: packExcluded('data/lot-tls.crt'),
      env: packExcluded('/.env'),
      api: packExcluded('/secrets/apiKey.txt'),
      pem: packExcluded('/certs/local.pem'),
      main: packExcluded('/out/main/index.js'),
      pkg: packExcluded('/package.json'),
      src: packExcluded('/src/main/index.ts')
    }))
  `], { cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8' })
  const result = JSON.parse(raw) as Record<string, boolean>
  assert.equal(result.data, true)
  assert.equal(result.home, true)
  assert.equal(result.key, true)
  assert.equal(result.cert, true)
  assert.equal(result.env, true)
  assert.equal(result.api, true)
  assert.equal(result.pem, true)
  assert.equal(result.main, false)
  assert.equal(result.pkg, false)
  assert.equal(result.src, true)
})
