// 临时:启用 mock API 的 vite 配置,用于 A19 移动端溢出实测(验证完删除,不提交)
import { defineConfig, mergeConfig } from 'vite'
import base from './vite.config'
import { createMockApiPlugin } from './vite-mock-plugin'

export default mergeConfig(
  base,
  defineConfig({
    plugins: [createMockApiPlugin()],
    server: { port: 5199, host: '127.0.0.1' },
  }),
)
