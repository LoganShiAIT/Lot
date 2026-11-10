import { mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const WORKDIR_RE =
  /(?:^|[\s：:「"'（(])([A-Za-z]:[\\/][^\s，。；,;"']+|~(?:[/\\][^\s，。；,;"']*)?|\/(?:Users|private|tmp|var|opt|Volumes|home|Applications)[^\s，。；,;"']*)/

/** Pull a Windows drive path, a ~/ path, or a macOS absolute path out of an execution request. */
export function extractWorkdir(text: string): string | null {
  const match = text.match(WORKDIR_RE)
  return match?.[1] ?? null
}

export function expandHome(input: string): string {
  if (input === '~') return homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) return path.join(homedir(), input.slice(2))
  return input
}

/** Expand ~ and keep an already-absolute path. Relative paths resolve against the process cwd. */
export function resolveWorkdir(input: string): string {
  const expanded = expandHome(input.trim())
  if (path.win32.isAbsolute(expanded) || path.posix.isAbsolute(expanded)) return expanded
  return path.resolve(expanded)
}

function statOrNull(target: string) {
  try {
    return statSync(target)
  } catch {
    return null
  }
}

export type ProjectDirResolution = { ok: true; dir: string } | { ok: false; reason: string }

/** 已保存的工作目录要能用，必须是绝对路径且已经是存在的目录。 */
function savedDirUsable(saved: string | undefined): string | null {
  if (!saved) return null
  const expanded = expandHome(saved.trim())
  if (!path.win32.isAbsolute(expanded) && !path.posix.isAbsolute(expanded)) return null
  return statOrNull(expanded)?.isDirectory() ? expanded : null
}

/**
 * 解析执行的项目目录（project-workspace）：句子里点名的绝对路径优先，先展开 `~`；
 * 存在的是目录就用它，是文件就用父目录，不存在就失败。没有点名路径时用已保存的
 * `harness.cwd`，再退 `codex.cwd`。相对路径和进程当前目录都不算。
 */
export function resolveProjectDir(input: {
  named: string | null
  savedHarness?: string
  savedCodex?: string
}): ProjectDirResolution {
  if (input.named) {
    const expanded = expandHome(input.named.trim())
    if (path.win32.isAbsolute(expanded) || path.posix.isAbsolute(expanded)) {
      const stat = statOrNull(expanded)
      if (stat?.isDirectory()) return { ok: true, dir: expanded }
      if (stat?.isFile()) return { ok: true, dir: path.dirname(expanded) }
      return { ok: false, reason: `没找到项目目录：${expanded} 不存在。` }
    }
  }
  const saved = savedDirUsable(input.savedHarness) ?? savedDirUsable(input.savedCodex)
  if (saved) return { ok: true, dir: saved }
  return {
    ok: false,
    reason: '需要项目目录：这句话里没有可用的绝对路径，也没有可用的已保存工作目录。'
  }
}

/** workspace 的路径由项目目录拼出来，不另存字段。 */
export function workspaceDir(projectDir: string): string {
  return path.join(projectDir, 'workspace')
}

export type WorkspaceResult = { ok: true; workspace: string } | { ok: false; reason: string }

/**
 * 确保 `<项目>/workspace` 是目录：没有就建；已是目录则沿用，保留里面的内容；
 * 它本身是文件或创建失败时返回原因，调用方不往下走。不写任何标记文件。
 */
export function ensureWorkspace(projectDir: string): WorkspaceResult {
  const workspace = workspaceDir(projectDir)
  const stat = statOrNull(workspace)
  if (stat) {
    if (stat.isDirectory()) return { ok: true, workspace }
    return { ok: false, reason: `${workspace} 已存在且不是目录，当不成 workspace。` }
  }
  try {
    // 不递归：项目目录本身必须已经在，丢了这个项目就失败，不替用户建项目
    mkdirSync(workspace)
  } catch (err) {
    return { ok: false, reason: `创建 ${workspace} 失败：${err instanceof Error ? err.message : String(err)}` }
  }
  return { ok: true, workspace }
}
