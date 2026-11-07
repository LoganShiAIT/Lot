import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { markIconPng } from '../src/main/utils/icon'

mkdirSync('build', { recursive: true })
writeFileSync('build/icon.png', markIconPng(1024))

const iconset = 'build/icon.iconset'
rmSync(iconset, { recursive: true, force: true })
mkdirSync(iconset)
const specs: [number, string][] = [
  [16, 'icon_16x16.png'],
  [32, 'icon_16x16@2x.png'],
  [32, 'icon_32x32.png'],
  [64, 'icon_32x32@2x.png'],
  [128, 'icon_128x128.png'],
  [256, 'icon_128x128@2x.png'],
  [256, 'icon_256x256.png'],
  [512, 'icon_256x256@2x.png'],
  [512, 'icon_512x512.png'],
  [1024, 'icon_512x512@2x.png']
]
for (const [size, name] of specs) {
  execFileSync('sips', ['-z', String(size), String(size), 'build/icon.png', '--out', `${iconset}/${name}`])
}
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', 'build/icon.icns'])
rmSync(iconset, { recursive: true, force: true })
console.log('build/icon.icns')
