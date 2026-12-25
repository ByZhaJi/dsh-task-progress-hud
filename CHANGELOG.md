# 更新日志

## 0.2.1

- 包名统一为 `dsh-task-progress-hud`（插件 `name`、路由前缀、`/dsh-task-progress/state` 不变）。
- `package.json` 增加 `icon.svg` 打包项与 `author`。
- 新增 `publish.mjs` 一键发布脚本（GitHub 建仓上传 / npm publish / 插件市场 PR）。

## 0.2.0

- 支持模型通过 `report_progress` 工具上报 `percent / stage / note / done`。
- 进度持久化到 `~/.dsh/dsh-task-progress/reports.json`，重启不丢。
- 新 turn 开始时旧报告自动作废，避免显示上一轮进度。
- 客户端跟随当前正在查看的会话（useUiSession），不再只盯运行中最活跃的会话。
- 无 report 时按 todo 清单推导百分比，HUD 始终可见。
- 顶部右侧 HUD：大号百分比、进度条、阶段、说明、TODO 列表。

## 0.1.0

- 首个可用版本：host 路由 + client overlay HUD + `/dsh-task-progress/state` 调试接口。
