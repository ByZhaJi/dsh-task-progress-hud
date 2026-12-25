/**
 * dsh-task-progress 客户端插件 —— 全局任务进度 HUD
 *
 * 落点：shell.overlay（根作用域浮层），任意会话都能看到。
 * 数据：轮询 /dsh-task-progress/state（host 端 index.js 提供）
 * 展示：大号百分比 + 进度条 + 当前阶段 + todo 列表 + 最近工具
 *
 * 不依赖任何客户端内部服务，只用 React + slots。
 */
window.__ModuleLoader__.load({
  id: "dsh-task-progress-hud",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback } = React;

    const API = "/dsh-task-progress/state";
    const OPEN_KEY = "dsh-task-progress:open";
    const REMEMBER_KEY = "dsh-task-progress:last";
    const CLIENT_ID = Math.random().toString(36).slice(2, 10);
    let UI_SESSION = null;

    function readCurrentId() {
      try {
        const src = UI_SESSION && UI_SESSION.adapter && UI_SESSION.adapter.current;
        const snap = src && typeof src.getSnapshot === "function" ? src.getSnapshot() : null;
        const key = snap && snap.key;
        return typeof key === "string" && key ? key : undefined;
      } catch {
        return undefined;
      }
    }

    const CSS = `
.dsh-tp-root {
  position: fixed;
  top: 46px;
  right: 14px;
  z-index: 9997;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
    "Microsoft YaHei", sans-serif;
  font-size: 12px;
  line-height: 1.45;
  color: #f4f4f5;
  pointer-events: none;
  user-select: none;
  -webkit-app-region: no-drag;
}
.dsh-tp-root * { box-sizing: border-box; }
.dsh-tp-card {
  pointer-events: auto;
  width: 288px;
  border-radius: 14px;
  background: rgba(24, 24, 27, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.10);
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.38);
  overflow: hidden;
  backdrop-filter: blur(10px);
  -webkit-app-region: no-drag;
}
.dsh-tp-card.is-collapsed { width: auto; }
.dsh-tp-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  cursor: pointer;
  -webkit-app-region: no-drag;
}
.dsh-tp-title {
  flex: 1;
  font-size: 11px;
  letter-spacing: 0.06em;
  color: #a1a1aa;
  white-space: nowrap;
}
.dsh-tp-pill-pct {
  font-size: 12px;
  font-weight: 700;
  color: #f4f4f5;
  font-variant-numeric: tabular-nums;
}
.dsh-tp-chevron {
  color: #a1a1aa;
  font-size: 10px;
  margin-left: 2px;
}
.dsh-tp-body { padding: 2px 12px 12px; }
.dsh-tp-bigline {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  margin-bottom: 6px;
}
.dsh-tp-pct {
  font-size: 34px;
  font-weight: 800;
  line-height: 1;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  background: linear-gradient(120deg, #67e8f9 0%, #a78bfa 55%, #f0abfc 100%);
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
}
.dsh-tp-pct-unit {
  font-size: 14px;
  font-weight: 600;
  color: #a1a1aa;
  margin-left: 1px;
  -webkit-text-fill-color: #a1a1aa;
}
.dsh-tp-live {
  margin-left: auto;
  padding-bottom: 4px;
  font-size: 10px;
  color: #86efac;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.dsh-tp-live.is-idle { color: #a1a1aa; }
.dsh-tp-live.is-done { color: #67e8f9; }
.dsh-tp-dot {
  width: 6px; height: 6px; border-radius: 50%;
  background: currentColor;
}
.dsh-tp-dot.is-running {
  animation: dsh-tp-pulse 1.1s ease-in-out infinite;
}
@keyframes dsh-tp-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(0.75); }
}
.dsh-tp-track {
  height: 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.10);
  overflow: hidden;
}
.dsh-tp-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #22d3ee 0%, #818cf8 60%, #e879f9 100%);
  transition: width 0.45s cubic-bezier(0.22, 1, 0.36, 1);
}
.dsh-tp-fill.is-indeterminate {
  width: 35% !important;
  animation: dsh-tp-slide 1.2s ease-in-out infinite;
}
@keyframes dsh-tp-slide {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(320%); }
}
.dsh-tp-stage {
  margin-top: 8px;
  font-size: 13px;
  font-weight: 600;
  color: #f4f4f5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-tp-note {
  margin-top: 2px;
  color: #a1a1aa;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-tp-todos {
  margin: 10px 0 0;
  padding: 9px 0 0;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 150px;
  overflow-y: auto;
}
.dsh-tp-todo {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 11.5px;
  color: #d4d4d8;
}
.dsh-tp-todo.is-done { color: #71717a; text-decoration: line-through; }
.dsh-tp-todo.is-active { color: #f4f4f5; font-weight: 600; }
.dsh-tp-todo-mark { flex: none; width: 14px; text-align: center; }
.dsh-tp-foot {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  align-items: center;
  gap: 6px;
  color: #8f8f99;
  font-size: 10.5px;
  white-space: nowrap;
  overflow: hidden;
}
.dsh-tp-foot-tool {
  color: #c4b5fd;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-tp-err {
  color: #fca5a5;
  font-size: 10.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
`;

    /* ── 工具函数 ─────────────────────────────────────── */

    function readOpen() {
      try {
        const v = window.localStorage.getItem(OPEN_KEY);
        return v === null ? true : v === "1";
      } catch {
        return true;
      }
    }

    function writeOpen(open) {
      try {
        window.localStorage.setItem(OPEN_KEY, open ? "1" : "0");
      } catch {}
    }

    function fmtPct(n) {
      if (typeof n !== "number" || !Number.isFinite(n)) return null;
      if (Math.abs(n - Math.round(n)) < 0.05) return String(Math.round(n));
      return Number(n.toFixed(1)).toString();
    }

    function pickActiveId(list) {
      if (!list || !list.byId) return undefined;
      const rows = Object.keys(list.byId).map((k) => list.byId[k]);
      // 主视图当前打开的会话
      const main = rows.find((r) => r && r.retainedBy && r.retainedBy.mainView > 0);
      if (main) return main.id;
      // 其次：正在运行的会话
      const running = rows.find((r) => r && r.running);
      if (running) return running.id;
      return undefined;
    }

    /* ── 主组件 ───────────────────────────────────────── */

    const TaskProgressHud = (props) => {
      const useSessions = props && props.useSessions;
      const sessionList = useSessions ? useSessions((s) => s) : null;
      const sessionListRef = useRef(sessionList);
      sessionListRef.current = sessionList;

      const [currentId, setCurrentId] = useState(readCurrentId);

      useEffect(() => {
        const src = UI_SESSION && UI_SESSION.adapter && UI_SESSION.adapter.current;
        if (!src || typeof src.subscribe !== "function") return undefined;
        const sync = () => setCurrentId(readCurrentId());
        const unsub = src.subscribe(sync);
        sync();
        return typeof unsub === "function" ? unsub : undefined;
      }, []);

      const activeId =
        currentId || (useSessions ? useSessions((s) => pickActiveId(s)) : undefined);

      const activeRef = useRef(activeId);
      activeRef.current = activeId;

      const [data, setData] = useState(null);
      const [open, setOpen] = useState(readOpen);
      const [error, setError] = useState(null);

      const toggle = useCallback(() => {
        setOpen((prev) => {
          const next = !prev;
          writeOpen(next);
          return next;
        });
      }, []);

      useEffect(() => {
        let alive = true;
        let timer = null;

        const tick = async () => {
          try {
            const id = activeRef.current;
            const diag = encodeURIComponent(
              JSON.stringify({
                v: "0.2.1",
                cid: CLIENT_ID,
                href: typeof window !== "undefined" ? String(window.location.href) : "",
                useSessions: typeof useSessions === "function",
                activeId: id || null,
                currentId: currentId || null,
                hasUiSession: !!UI_SESSION,
                hasAdapter: !!(UI_SESSION && UI_SESSION.adapter),
                hasCurrent: !!(UI_SESSION && UI_SESSION.adapter && UI_SESSION.adapter.current),
                mainIds: (() => {
                  const list = sessionListRef.current;
                  if (!list || !list.byId) return null;
                  return Object.values(list.byId)
                    .filter((r) => r && r.retainedBy && (r.retainedBy.mainView ?? 0) > 0)
                    .map((r) => r.id);
                })(),
              }),
            );
            const url = id
              ? `${API}?sessionId=${encodeURIComponent(id)}&client=1&diag=${diag}`
              : `${API}?client=1&diag=${diag}`;
            const res = await fetch(url, { cache: "no-store" });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const json = await res.json();
            if (!alive) return;
            setData(json);
            setError(null);
            if (json && json.sessionId) {
              try {
                window.localStorage.setItem(REMEMBER_KEY, json.sessionId);
              } catch {}
            }
          } catch (e) {
            if (alive) setError(String(e && e.message ? e.message : e));
          }
          if (alive) timer = window.setTimeout(tick, open ? 900 : 1600);
        };

        tick();
        return () => {
          alive = false;
          if (timer) window.clearTimeout(timer);
        };
      }, [open, activeId]);

      const percent = data && typeof data.percent === "number" ? data.percent : null;
      const todos = data && Array.isArray(data.todos) ? data.todos : [];
      const counts = (data && data.counts) || { total: 0, completed: 0, inProgress: 0, pending: 0 };
      const running = !!(data && data.running);
      const done = !!(data && data.done);
      const hasAnything =
        running ||
        percent !== null ||
        todos.length > 0 ||
        !!(data && (data.stage || data.note));
      if (!hasAnything) return null;

      const pctText = fmtPct(percent);
      const indeterminate = percent === null && running;
      const liveClass = done ? "is-done" : running ? "" : "is-idle";
      const liveText = done ? "已完成" : running ? "执行中" : "空闲";

      const pill = h(
        "div",
        {
          className: "dsh-tp-head",
          onClick: toggle,
          title: open ? "点击收起" : "点击展开任务进度",
          role: "button",
          "aria-label": "任务进度",
        },
        h("span", { style: { fontSize: "12px" } }, done ? "✅" : "⚡"),
        h("span", { className: "dsh-tp-title" }, open ? "任务进度" : "进度"),
        h(
          "span",
          { className: "dsh-tp-pill-pct" },
          pctText === null ? "…" : `${pctText}%`,
        ),
        h("span", { className: "dsh-tp-chevron" }, open ? "▾" : "▸"),
      );

      if (!open) {
        return h(
          "div",
          { className: "dsh-tp-root" },
          h("style", null, CSS),
          h("div", { className: "dsh-tp-card is-collapsed" }, pill),
        );
      }

      const body = h(
        "div",
        { className: "dsh-tp-body" },
        h(
          "div",
          { className: "dsh-tp-bigline" },
          h(
            "span",
            { className: "dsh-tp-pct", "aria-label": "完成百分比" },
            pctText === null ? "--" : pctText,
            pctText === null
              ? null
              : h("span", { className: "dsh-tp-pct-unit" }, "%"),
          ),
          h(
            "span",
            { className: `dsh-tp-live ${liveClass}` },
            h("span", {
              className: `dsh-tp-dot${running ? " is-running" : ""}`,
            }),
            liveText,
          ),
        ),
        h(
          "div",
          { className: "dsh-tp-track" },
          h("div", {
            className: `dsh-tp-fill${indeterminate ? " is-indeterminate" : ""}`,
            style: { width: `${percent === null ? 0 : Math.max(0, Math.min(100, percent))}%` },
          }),
        ),
        data && data.stage
          ? h("div", { className: "dsh-tp-stage", title: data.stage }, data.stage)
          : null,
        data && data.note
          ? h("div", { className: "dsh-tp-note", title: data.note }, data.note)
          : null,
        todos.length > 0
          ? h(
              "ul",
              { className: "dsh-tp-todos" },
              todos.map((t, i) =>
                h(
                  "li",
                  {
                    key: i,
                    className:
                      "dsh-tp-todo" +
                      (t.status === "completed"
                        ? " is-done"
                        : t.status === "in_progress"
                          ? " is-active"
                          : ""),
                  },
                  h(
                    "span",
                    { className: "dsh-tp-todo-mark" },
                    t.status === "completed" ? "✓" : t.status === "in_progress" ? "◐" : "○",
                  ),
                  h("span", null, t.content),
                ),
              ),
            )
          : null,
        h(
          "div",
          { className: "dsh-tp-foot" },
          data && data.lastTool
            ? h("span", { className: "dsh-tp-foot-tool" }, `🔧 ${data.lastTool}`)
            : h("span", null, "暂无工具调用"),
          data && typeof data.step === "number" && data.step > 0
            ? h("span", null, `· 第 ${data.step} 步`)
            : null,
          counts.total > 0
            ? h("span", null, `· ${counts.completed}/${counts.total}`)
            : null,
        ),
        error
          ? h(
              "div",
              { className: "dsh-tp-err", title: error },
              `状态读取失败：${error}`,
            )
          : null,
      );

      return h(
        "div",
        { className: "dsh-tp-root" },
        h("style", null, CSS),
        h("div", { className: "dsh-tp-card" }, pill, body),
      );
    };

    exports.name = "dsh-task-progress-hud";
    exports.inject = ["slots", "uiSession"];
    exports.apply = (ctx) => {
      try {
        UI_SESSION = ctx.uiSession;
      } catch {}
      ctx.slots.inject("shell.overlay", () =>
        ctx.slots.register(
          { name: "shell.overlay", id: "dsh-task-progress-hud", order: 60 },
          TaskProgressHud,
        ),
      );
    };

    return module.exports;
  },
});
