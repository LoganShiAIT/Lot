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
