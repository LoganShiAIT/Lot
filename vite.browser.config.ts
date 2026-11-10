import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 浏览器预览（npm run dev:browser）：只起渲染层，数据来自 src/renderer/mock/lot-mock.ts。
// Electron 应用本体仍用 npm run dev（electron-vite）。
export default defineConfig({
  root: 'src/renderer',
  plugins: [react()],
  server: {
    port: 5188,
    open: '/browser.html'
  }
})
