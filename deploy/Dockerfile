# deploy/Dockerfile —— 公网部署（D13：域名直接对外）
#
# 两段式。第二段小得出奇，而那正是 `dependencies: {}` 换来的：
#
#   构建段  装 devDependencies（vite / react / typescript）→ 打出 dist/
#   运行段  **一个 node_modules 都不带** —— 引擎和服务端零运行时依赖，
#           Node 22.18+ 直接跑 .ts，所以运行时只要源码 + dist + 一份规则配置
#
# 也就是说线上跑的**就是仓库里那份源码**，没有编译产物这一层。
# 出了问题，`docker exec` 进去看到的行号和你本地一模一样。
#
# ---------------------------------------------------------------------------
# ⚠️ Node 版本不能低于 22.18
#
# 低于它就没有内置的 TypeScript 类型擦除，`node server/index.ts` 起不来。
# package.json 的 engines 写着这一条，这里的基础镜像要跟着它走。

FROM node:22-alpine AS build
WORKDIR /app

# 先只拷依赖清单：改代码不改依赖时这一层能命中缓存
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# ---------------------------------------------------------------------------

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production

# 运行时要的四样，一样不多：
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/engine ./engine
COPY --from=build /app/server ./server
# ★ 规则数值。引擎 `import ... with { type: 'json' }` 的就是它 ——
#   漏了这一份，容器会在启动时因为找不到模块而直接退出
COPY --from=build /app/docs/data ./docs/data
COPY --from=build /app/dist ./dist

# 存档、崩溃恢复日志、LLM 设置都落在这里。compose 里挂成卷
RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 8080

# 健康检查用服务端自带的 /health（外部 uptime 监控指的也是它）
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health >/dev/null || exit 1

# ⚠️ 讲师密码**只从环境变量来**，永远不进镜像、不进仓库。
#    没配的话服务端会随机生成一个并在启动横幅里打印一次。
CMD ["node", "server/index.ts", "--port", "8080", "--data", "/app/data"]
