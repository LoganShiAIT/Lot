# Design

## Context

见 proposal.md 的动机。影响本设计的现状事实：

- 三条分支同源于 47d3ba2（= 当前 main），main 之后未动；cursor 线最新（19 提交，至 11-08 晚），mac-implementation 线 2 提交（11-07 ~ 11-08 凌晨）。
- `git merge-tree` 试合并实测：7 个文件冲突、约 31 个冲突块，双向一致；`.gitignore`、`tools/index.ts`、`preload/index.ts` 可自动合并。
- 两条线各有一个接口形状几乎相同的任务执行后端：cursor 的 `CodexManager`（`src/main/codex/`）与 mac 的 harness manager（`src/main/harness/`），均为 `TaskUpdateListener` + 注入 `LotStore` + `startTask/stop/append` 生命周期映射。
- mac 把 App 重构为 `Shell.tsx` + `shellState.ts`；cursor 在旧 App 上叠加了 `MemoRail` / `PhonePanel` / `TaskStrip`。两组件集合互不知晓。
- 本地未跟踪的 `openspec/`（2 个 fix change）与 mac 分支跟踪的 openspec 文件路径零交集，合并不受未跟踪文件阻塞。

## Goals / Non-Goals

**Goals:**

- 单一分支线同时承载两边功能集，编译与全部验证门槛通过
- DeepSeek Harness 为唯一任务执行后端，Codex 彻底移除
- cursor 分支的 store 写安全语义完整存活
- 每一步可回滚、可审计（merge 提交与清理提交分离）

**Non-Goals:**

- Shell 架构与 MemoRail/PhonePanel/TaskStrip 的完整 UI 和解（后续独立 change）
- 重构任何一侧的内部实现
- Codex 以 feature flag 形式保留（已决定硬移除）
- rebase / squash 历史（merge 提交保留两条线的完整历史）

## Decisions

### D1 合并方向与历史形态

在 cursor 分支上 `git merge mac-implementation`，单个 merge 提交，不 rebase。

理由：cursor 携带最新提交与必须存活的 store 写安全语义（作为 ours 侧更安全）；merge 提交保留双线历史；main == merge-base，合并后可 fast-forward。
备选：两边分别合入 main——内容等价，但冲突解决发生在 main 上（风险面更大），且解决期间 cursor 仍处于分叉状态。

### D2 逐文件冲突解决原则

| 文件 | 原则 |
|---|---|
| `store/store.ts`（8 块） | **cursor 写安全语义无条件优先**（失败写入回滚、拒绝阻塞写、保护损坏数据文件）。mac 的 +163 行多为增量；与安全逻辑同线的改动，在 cursor 的安全结构上重表达 mac 的意图 |
| `main/index.ts`（7 块） | 取 mac 的 harness 接线（manager 生命周期、任务 IPC）+ 保留 cursor 全部接线（remote/controlServer、配对、打包、platform）。codex 接线（`CodexManager` 初始化、`codex:probe`）在解冲突时即丢弃，不保留与 harness 冲突的 codex 行 |
| `agent/index.ts`（3 块） | harness 为唯一后端。mac 重写幅度更大（126+），以 mac 的结构为主体，把 cursor 的小增量（15+，意图路由）嫁接过来并改指 harness |
| `App.tsx`（11 块） | 底线 = 编译通过 + 双方组件都挂载。采用 mac 的 Shell 宿主结构，cursor 的面板挂在旧 App 渲染它们的等效位置；布局与视觉打磨明确延后 |
| `styles.css`（1 块） | 规则取并集；主题已由 cursor 的 `lot-theme.css` 承载；仅当选择器直接打架影响构建时去重 |
| `package.json`（1 块） | 依赖并集；scripts 保留 mac 的 verify-harness / verify-lot-shell / verify-compaction 与 cursor 的 pack/test 脚本；codex 专属脚本在清理提交删除 |
| `package-lock.json` | 不手工解决，丢弃冲突标记后 `npm install` 重新生成 |

### D3 Codex 移除独立成清理提交

merge 冲突解决提交之后、单独一个提交删除 `src/main/codex/` 并清理 18 处引用。

理由：把"合并解读"与"后端移除"分开，各自可审、merge 提交可 bisect。备选（在解冲突时顺手移除）会让两类改动纠缠，无法审计。

### D4 `kind: 'codex'` 读兼容

既有数据文件中存在 `kind: 'codex'` 的任务记录。移除后端不迁移、不改写用户数据（与 cursor"保护数据文件、拒绝不必要重写"的安全姿态一致）：该枚举值保留为可识别、可展示的历史值，新任务只会产生 harness 侧的 kind。

### D5 验证门槛（按序）

1. 本地：`npm test`（含 store / intent / packIgnore / platform / iosProject 等既有测试）
2. 本地：mac 带入的三个验证脚本——`verify-harness.ts`、`verify-lot-shell.tsx`、`verify-compaction.ts`
3. 推送后 CI：cursor 的 macos-26 workflow 首次覆盖 mac 侧代码（desktop + iOS 26 SDK）

1、2 全绿才推送；CI 失败视为 main 推送的阻塞项。

### D6 openspec 收尾顺序

- 合并前：先把本地两个 fix change 提交进 cursor（避免未跟踪状态混进合并后的归档操作）
- 合并后：归档共 5 个已实施 change（mac 带入 3 个 + 本地 2 个），spec delta 随归档晋升到 `openspec/specs/`
- `build/` 与 `.zcode/` 维持不跟踪

## Risks / Trade-offs

- [App.tsx 底线式解决导致界面粗糙] → 接受；Shell 与面板的整合设计归属后续 change，视觉验收在那里做
- [harness manager 依赖的 store 字段/类型与 cursor 的 store 重写不一致] → 编译期即暴露；解决方向固定为 harness 适配 cursor 的 store 类型（store 安全优先）；`verify-harness.ts` 兜行为漂移
- [codex 引用清理遗漏（IPC 桥、UI 标签、脚本名）] → 清理提交含全库 grep 核对项；历史 `kind: 'codex'` 的渲染保留
- [macos-26 CI 首跑 mac 侧代码可能因环境失败] → 阻塞 main 推送；修复或明确降级处理后才 fast-forward
- [冲突块解读错误且未察觉] → 逐文件原则 + D3 提交分离 + D5 门槛收敛爆炸半径；merge 提交可整体 revert

## Migration Plan

执行顺序（与 tasks.md 对应）：

```
1. cursor: 提交本地 openspec 两个 fix change
2. cursor: git merge mac-implementation，按 D2 解决 7 文件
3. npm install 重生 lock → npm test + 三个 verify 脚本（D5-1/2）
4. 清理提交：删 src/main/codex/ + 18 处引用 + D4 读兼容（D3）
5. 重跑门槛（D5-1/2）
6. push cursor → main fast-forward → push main
7. openspec archive × 5
```

回滚：

- 冲突解决中：`git merge --abort`
- merge 提交后、推送前：`git reset --hard cd8bff3`
- main 已 fast-forward 后：revert 该 merge 提交（单提交可逆）

## Open Questions

（无阻塞性未知项。UI 整合细节已明确归属后续 change，不属于本设计需要回答的问题。）
