# 测试

## 命令

```bash
npm test                              # 类型检查 + tests/unit
npm run test:unit                     # 同一 runner
npm run test:smoke                    # 真实 agent/频道环境
bun run --cwd packages/web test       # Vue 工作台单元测试
bun run --cwd packages/web test:e2e   # Playwright，mock /api/* 与 /ws/rpc
bun run build                         # dist/cli.js、plugin-api、adapter guards
```

`npm test` 先运行 `npx tsc --noEmit`，再由 `node ./scripts/run-tests.mjs` 跑 `tests/unit/**/*.test.ts`。

## 单元测试

单元测试放在 `tests/unit/`，目录镜像 `src/`。它们必须稳定且不依赖外部服务：不启动真实 agent 进程，不登录微信，不访问网络。

规则：

1. 新测试默认放 `tests/unit/`，镜像源码子目录。
2. 文件名使用 `*.test.ts`。
3. 不要在仓库根目录留下临时脚本。
4. 真实环境测试不要放进默认套件。

Web 工作台是唯一的包级例外：Vue 与 jsdom 测试位于 `packages/web/src/__tests__/`，因为它们需要 Vite 的 Vue 转换与该包的 Vitest 配置。

## Smoke 测试

`tests/smoke/` 验证真实 ACP agent 启动、带凭据的回合与真实频道适配器，不属于 `npm test`。常见要求：

- 已安装并登录的 agent（Codex、Claude Code、OMP、Gemini、OpenCode 等）
- 频道相关用例需要配置好的频道
- 部分用例需要外网、本地 GUI 或扫码

```bash
npm run test:smoke
xacpx doctor --smoke --agent codex --workspace backend --verbose
```

## Dry run

Dry-run 不需要凭据即可模拟聊天，是检查命令路由与回复格式最快的方式：

```bash
bun run dry-run --chat-key wx:test -- "/status"
bun run dry-run --chat-key wx:test -- "/thread new session demo" "/status"
```

`--` 后的每个字符串是一条聊天消息。

## 目录

```text
tests/
  unit/         默认套件；镜像 src/
  integration/  预留的跨模块测试
  smoke/        真实环境测试
  helpers/      共享 fixture 与测试工具
scripts/
  run-tests.mjs 默认 runner
packages/web/
  src/__tests__/ Vitest（Vue/jsdom）
  e2e/           Playwright
src/            仅生产代码
```

`tests/integration/` 用于确实跨模块的测试。`tests/helpers/` 存放共享 fixture；先内联，确认复用后再提取。

新增测试类型时，在 `tests/` 下增加子目录，不要把测试放回 `src/`。

## 相关

- [贡献指南](/zh/development/contributing)
- [代码地图](/zh/development/code-wiki)
