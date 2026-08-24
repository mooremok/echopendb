import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'

// 端口已登记在根目录 readme.md「端口策略」：Vite 固定 37173，只监听本机回环
export default defineConfig({
  plugins: [react()],
  server: {
    port: 37173,
    host: '127.0.0.1',
    strictPort: true,
  },
})
