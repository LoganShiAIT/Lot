const directoryRules = [
  /^\/src($|\/)/,
  /^\/ios($|\/)/,
  /^\/HandoffDocs($|\/)/,
  /^\/dist($|\/)/,
  /^\/\.github($|\/)/,
  /^\/scripts($|\/)/,
  /^\/\.git($|\/)/
]

export function packExcluded(filePath) {
  const text = String(filePath).replaceAll('\\', '/')
  const base = text.split('/').filter(Boolean).pop() ?? text
  if (base === 'lot-data.json' || base === 'lot-tls.key' || base === 'lot-tls.crt' || base === '.env' || base.endsWith('.pem')) return true
  if (/api[-_]?key/i.test(base)) return true
  const rooted = text.startsWith('/') ? text : `/${text}`
  return directoryRules.some((rule) => rule.test(rooted))
}
