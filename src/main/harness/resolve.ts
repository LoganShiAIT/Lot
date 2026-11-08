import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface ResolvedDsh {
  command: string
  shell: boolean
}

export const HOST_NOT_FOUND = '找不到执行宿主 dsh。已拒绝委派，没有启动 Codex。'

function shellForLoginLookup(): string {
  const shell = process.env.SHELL ?? ''
  if (shell.endsWith('/zsh') || shell.endsWith('/bash')) return shell
  return '/bin/zsh'
}

function absoluteFromLoginOutput(stdout: string): string | null {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('/'))
  return lines.at(-1) ?? null
}

async function lookupOnPath(): Promise<string | null> {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('where.exe', ['dsh'], { timeout: 8000, windowsHide: true })
      const line = stdout
        .split(/\r?\n/)
        .map((item) => item.trim())
        .find((item) => item.length > 0)
      return line ?? null
    } catch {
      return null
    }
  }
  try {
    const { stdout } = await execFileAsync(shellForLoginLookup(), ['-lic', 'command -v dsh'], { timeout: 8000 })
    return absoluteFromLoginOutput(stdout)
  } catch {
    return null
  }
}

function looksLikePath(command: string): boolean {
  return isAbsolute(command) || command.includes('/') || command.includes('\\')
}

/** Settings command wins. Otherwise ask a login shell so a Dock launch can still see nvm. */
export async function resolveDshCommand(configured?: string): Promise<ResolvedDsh> {
  const command = configured?.trim() || (await lookupOnPath())
  if (!command || (looksLikePath(command) && !existsSync(command))) throw new Error(HOST_NOT_FOUND)
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)
  return { command, shell }
}

/**
 * Child env for dsh. Never inserts Lot's chat API key. If that key is already
 * present in the environment, drop it so the harness keeps its own credential file.
 */
export function hostEnvironment(base: NodeJS.ProcessEnv, lotApiKey?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  if (!lotApiKey) return env
  for (const [name, value] of Object.entries(env)) {
    if (value === lotApiKey) delete env[name]
  }
  return env
}
