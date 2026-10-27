// W-04 最小真实验证：流式对话往返（消耗极小：一条短消息）
// 运行：npx tsx scripts/verify-model.ts
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { streamChat, type ModelConfig } from '../src/main/models/openaiCompat'

async function main(): Promise<void> {
  const settings = JSON.parse(readFileSync(join(process.env.APPDATA!, 'Lot', 'settings.json'), 'utf-8'))
  const cfg: ModelConfig = settings.model
  if (!cfg?.apiKey) throw new Error('settings.json 未配置模型')
  console.log(`provider=${cfg.baseUrl} model=${cfg.model}`)

  let full = ''
  let chunks = 0
  for await (const ev of streamChat(cfg, [{ role: 'user', content: '只回复两个字：好的' }])) {
    if (ev.type !== 'delta') continue
    chunks++
    process.stdout.write(ev.text)
    full += ev.text
  }
  console.log(`\nOK 流式往返成功：${chunks} 个 delta，回复 ${full.length} 字`)
}

main().catch((e) => { console.error('FAIL', e.message); process.exit(1) })
