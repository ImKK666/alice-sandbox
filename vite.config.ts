import { resolve } from 'node:path';

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 07 号文档「构建」一节：vite@7.3.6 + @vitejs/plugin-react@5.2.0，**故意冻结**。
// Vite 8 的收益是「构建快 10~30 倍」，而本项目的构建只有几秒 —— 收益为零，
// 而风险实打实（rollupOptions 重命名、esbuild→oxc、dev 模式内存涨 7 倍）。
//
// base: './' —— 产物可以从任意子路径提供，将来 M5 挂到服务端某个前缀下不用改配置。
export default defineConfig({
  root: 'web',
  base: './',
  plugins: [react()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    // 教室机器的浏览器基线是 Chromium 114（07 号文档）
    target: 'chrome114',
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'web/index.html'),
        // check.html 必须一起进产物：它是**不依赖 React、不依赖构建**的纯 HTML 自检页，
        // 到了机房先开这一页看内核版本 / 分辨率 / 中文字体样张 / tabular-nums 有没有生效。
        // 07 号文档把这半天的实测排在 M1，结果比任何选型讨论都硬。
        check: resolve(import.meta.dirname, 'web/check.html'),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
