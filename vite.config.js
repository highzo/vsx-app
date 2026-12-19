import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import uni from '@dcloudio/vite-plugin-uni'

// 源码已从 src/ 平移到项目根，告诉 vite-plugin-uni 去哪找 pages.json / manifest.json
process.env.UNI_INPUT_DIR = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  plugins: [uni()],
  server: {
    // 手机调试时直接开局域网地址，扫一眼就能连
    host: '0.0.0.0',
    port: 5190,
  },
})
