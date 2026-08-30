// 只声明本项目真正用到的那几种非 TS 模块。
//
// 刻意**不** `/// <reference types="vite/client" />` —— 那会顺带把 node 的类型拉进界面层，
// 于是 `import { readFileSync } from 'node:fs'` 又变成合法的了。
// tsconfig.web.json 里 `"types": []` 这道保险不能被一行 reference 抵消掉。

declare module '*.css';
