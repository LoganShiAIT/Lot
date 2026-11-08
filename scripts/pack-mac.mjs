// 在 Linux 上打出未签名的 macOS .app。不制作 DMG，不签名，不公证，也不上传。
import { packager } from '@electron/packager'

const arch = process.argv.includes('--arch=x64') ? 'x64' : 'arm64'

const apps = await packager({
  dir: new URL('..', import.meta.url).pathname,
  name: 'Lot',
  platform: 'darwin',
  arch,
  out: 'dist/mac',
  overwrite: true,
  asar: true,
  appVersion: '0.2.0',
  appBundleId: 'local.lot.desktop',
  appCategoryType: 'public.app-category.productivity',
  prune: true,
  ignore: [
    /^\/src($|\/)/,
    /^\/ios($|\/)/,
    /^\/HandoffDocs($|\/)/,
    /^\/dist($|\/)/,
    /^\/\.github($|\/)/,
    /^\/scripts($|\/)/,
    /^\/\.git($|\/)/
  ]
})

console.log(apps.join('\n'))
