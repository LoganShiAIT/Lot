// 首批本机工具（W-06）：只读批——list_dir / read_file。
// 约定范围（首批，可在设置中扩展）：用户主目录下 Documents / Desktop / Downloads。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'

export interface ToolDef {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface ToolResult {
  ok: boolean
  output: string
}

export function allowedRoots(): string[] {
  const home = homedir()
  return [join(home, 'Documents'), join(home, 'Desktop'), join(home, 'Downloads')].map((p) => resolve(p))
}

function guardPath(input: string): string {
  const p = resolve(input.replace(/^~(?=[/\\])/, homedir()))
  const ok = allowedRoots().some((root) => p === root || p.startsWith(root + sep))
  if (!ok) throw new Error(`路径超出约定范围（首批：Documents / Desktop / Downloads）：${p}`)
  return p
}

export const TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: '列出目录内容。返回名称与是否目录。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '目录绝对路径' } },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取文本文件内容（最多 64KB）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件绝对路径' },
          max_bytes: { type: 'number', description: '最多读取字节数，默认 65536' }
        },
        required: ['path']
      }
    }
  }
]

export function executeTool(name: string, argsJson: string): ToolResult {
  let args: Record<string, unknown>
  try {
    args = JSON.parse(argsJson || '{}')
  } catch {
    return { ok: false, output: `参数不是合法 JSON：${argsJson.slice(0, 100)}` }
  }
  try {
    if (name === 'list_dir') {
      const p = guardPath(String(args.path))
      const entries = readdirSync(p).map((e) => {
        const isDir = statSync(join(p, e)).isDirectory()
        return `${isDir ? '[D] ' : '    '}${e}`
      })
      return { ok: true, output: entries.slice(0, 500).join('\n') || '(空目录)' }
    }
    if (name === 'read_file') {
      const p = guardPath(String(args.path))
      const max = Math.min(Number(args.max_bytes) || 65536, 262144)
      const buf = readFileSync(p)
      const text = buf.subarray(0, max).toString('utf-8')
      return { ok: true, output: buf.length > max ? text + `\n…(截断，共 ${buf.length} 字节)` : text }
    }
    return { ok: false, output: `未知工具：${name}` }
  } catch (err) {
    return { ok: false, output: `工具执行失败：${(err as Error).message}` }
  }
}
