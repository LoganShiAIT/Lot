import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const PATCH = `# Lot profile patch. Uses the harness account already stored in ~/.dsh.
# Does not read or write Lot's chat API key.
- id: agent-default-model
  name: '@deepseek-ai/dsh-agent-default-model'
  config:
    provider: deepseek-account
    model: deepseek-flash
    reasoningEffort: high
`

const WORKSPACE = `packages:
  - .

nodeLinker: hoisted
autoInstallPeers: false
`

export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/** Create the long-running lot profile when it is missing. Never touches desktop. */
export function ensureLotProfile(home = dshHome()): string {
  const dir = join(home, 'profiles', 'lot')
  const manifestPath = join(dir, 'package.json')
  if (!existsSync(manifestPath)) {
    mkdirSync(dir, { recursive: true })
    const manifest = {
      name: 'dsh-profile-lot',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } }
    }
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    writeFileSync(join(dir, 'cordis.patch.yml'), PATCH)
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), WORKSPACE)
    return dir
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    dsh?: { profile?: { bundles?: string[] } }
  }
  const bundles = manifest.dsh?.profile?.bundles ?? []
  if (!bundles.includes('@deepseek-ai/dsh-base') || !bundles.includes('@deepseek-ai/dsh-web-app')) {
    throw new Error('lot profile 已存在，但不是长驻的 dsh-base + dsh-web-app 组合。Lot 不会改写它，也不会改用 desktop profile。')
  }
  return dir
}
