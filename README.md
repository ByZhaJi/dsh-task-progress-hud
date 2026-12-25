# dsh-task-progress-hud

> DeepSeek Harness 实时任务进度 HUD —— 让「任务进度」一眼可见，百分比实时跳。

在 DeepSeek Harness（DSH）里跑长任务时，最难受的是不知道它干到哪了。
这个插件在界面右上角挂一个实时进度面板：**大号百分比数字 + 进度条 + 当前阶段 + TODO 列表 + 最近一次工具调用**。

数据来源有两路，自动合并：

1. **模型主动上报** —— 注册一个 `report_progress` 工具，模型在任务开始、每个阶段结束时调用一次，带上 `percent` / `stage` / `note` / `done`。
2. **会话事件流自动推导** —— 直接读 `turn/start`、`turn/end`、`step/start`、`tool/call`、`todo/write` 事件，模型就算一次没调用 `report_progress`，只要有 `todo_write` 清单，也能按完成比例算出百分比。

HUD 始终跟随你当前正在看的那一个会话（`uiSession` 绑定 / `mainView` 兜底），不会串到别的会话进度上。

## 界面长什么样

```
┌──────────────────────────────┐
│ ⚡ 任务进度                ▾ │
│                              │
│  66 %                    ● 执行中 │
│  ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░░░    │
│  编写代码                     │
│  正在跑单元测试                │
│  ─────────────────────────── │
│  ✓ 分析需求                   │
│  ◐ 写代码                     │
│  ○ 跑测试                     │
│  ─────────────────────────── │
│  🔧 pwsh · 第 3 步 · 2/3      │
└──────────────────────────────┘
```

- 面板右上角固定，可折叠成一个小胶囊（`⚡ 66%`），折叠状态存 `localStorage`。
- 没有任务在跑、也没有任何进度数据时，面板自动隐藏。
- 进度百分比优先级：`report_progress(done=true)` → 100；否则用 `report_progress(percent)`；否则用 `todo_write` 清单的完成比例；都没有就显示 `…` 不确定态。
- 进度上报落盘到 `~/.dsh/dsh-task-progress/reports.json`，宿主重启/插件重载后不丢。

## 安装

### 方式一：插件市场 / npm（推荐）

在 DSH 的插件市场里搜索 `dsh-task-progress-hud`，点安装。

或命令行：

```bash
dsh plugin add dsh-task-progress-hud
```

### 方式二：本地目录（link）

```bash
# 1. 把本仓库放到你的插件目录
git clone https://github.com/ByZhaJi/dsh-task-progress-hud.git ~/.dsh/plugins/dsh-task-progress-hud

# 2. 在 profile 的 package.json 里加上依赖与 bundle
#    ~/.dsh/profiles/<profile>/package.json
#      dependencies:  "dsh-task-progress-hud": "link:<绝对路径>/dsh-task-progress-hud"
#      dsh.profile.bundles:  末尾追加 "dsh-task-progress-hud"

# 3. 让 profile 的 node_modules 拿到它（pnpm 或手动复制一份）
```

DSH 开启 HMR 时会自动重载配置，无需重启；没有 HMR 时重启一次即可。

## 使用

### 由模型主动上报

插件注册的工具 `report_progress`，参数：

| 参数 | 类型 | 必填 | 说明 |
| :--- | :--- | :---: | :--- |
| `percent` | number | ✅ | 当前完成度 0–100 |
| `stage` | string | | 当前阶段短语，如「编写代码」 |
| `note` | string | | 一句话说明在做什么 |
| `done` | boolean | | 任务收尾时传 `true`，面板直接 100% 完成态 |

模型在任务中调用它即可：

```
report_progress({ percent: 35, stage: "编写代码", note: "实现 HUD 组件" })
report_progress({ percent: 80, stage: "运行测试" })
report_progress({ percent: 100, done: true })
```

### 由事件流自动推导

只要模型用了 `todo_write`（TODO 清单），插件会自动按 `completed / total` 计算百分比，
并把 `in_progress` 的那一条作为「当前阶段」。最近一次工具调用显示在底部。

### 提示词自动注入

插件会通过 `systemPrompt.section` 向每个会话注入一段说明，告诉模型在任务开始、
每个阶段结束、任务收尾时调用 `report_progress`，无需手动配置提示词。

## HTTP 接口（host 端）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| GET | `/dsh-task-progress/state?sessionId=<id>` | 当前进度 JSON（客户端 HUD 轮询） |
| GET | `/dsh-task-progress/debug` | 各会话的原始派生状态 |

`/state` 返回字段：

```json
{
  "ok": true,
  "version": "0.2.1",
  "time": 1766000000000,
  "sessionId": "session-xxx",
  "running": true,
  "percent": 66.6,
  "done": false,
  "stage": "运行测试",
  "note": "正在验证",
  "todos": [{ "content": "分析需求", "status": "completed" }],
  "counts": { "total": 3, "completed": 1, "inProgress": 1, "pending": 1 },
  "turn": 1,
  "step": 3,
  "lastTool": "pwsh",
  "lastToolArgs": "{\"command\":\"ls\"}",
  "lastToolAt": 1766000000000,
  "toolCount": 7,
  "lastEventAt": 1766000000000,
  "sessionCount": 2
}
```

只监听回环地址（`127.0.0.1` / `::1`），非 GET 返回 405，非回环返回 403。零外部依赖。

## 兼容性

- DSH `>=0.2.1-0 <0.4.0-0`
- host 端 `index.js` 纯 ESM，零依赖
- client 端 `client.js` 只用 React 与 `slots`，不碰任何内部服务

## 许可

MIT
