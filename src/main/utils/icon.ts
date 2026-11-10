// 应用标志来自 src/main/assets 里的双环 PNG。菜单栏只用剪影的透明度，涂成黑色模板图标。
import { nativeImage, type NativeImage } from 'electron'

export function loadAppIcon(filePath: string): NativeImage {
  return nativeImage.createFromPath(filePath)
}

export function loadTrayTemplate(filePath: string): NativeImage {
  const source = nativeImage.createFromPath(filePath)
  if (source.isEmpty()) return source
  const scaled = source.resize({ width: 22, height: 22 })
  const { width, height } = scaled.getSize()
  const bitmap = scaled.toBitmap()
  const painted = Buffer.alloc(bitmap.length)
  for (let i = 0; i < bitmap.length; i += 4) {
    painted[i] = 0
    painted[i + 1] = 0
    painted[i + 2] = 0
    painted[i + 3] = bitmap[i + 3]
  }
  const image = nativeImage.createFromBitmap(painted, { width, height })
  image.setTemplateImage(true)
  return image
}
