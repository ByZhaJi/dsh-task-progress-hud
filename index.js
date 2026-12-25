/**
 * dsh-task-progress — DeepSeek Harness 任务进度实时面板（host 端）
 *
 * 三件事：
 *   1. 注册模型工具 report_progress：模型可以主动上报「完成百分比 + 阶段 + 说明」
 *   2. 暴露 HTTP 接口 GET /dsh-task-progress/state：浏览器端 HUD 轮询用
 *      状态来源 = 会话事件流（turn/start、turn/end、step/start、tool/call、todo/write）
 *                 + report_progress 上报
 *   3. 每个 agent 会话独立维护派生状态，增量读取会话事件，不重复扫描
 *
 * 零外部依赖，纯 ESM，兼容 DeepSeek Harness 0.2.x / 0.3.x。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-task-progress-hud'

export const inject = ['sessions']

const VERSION = '0.2.1'
const ROUTE_PREFIX = '/dsh-task-progress'
const TOOL_NAME = 'report_progress'

/** 最近一次上报落盘的位置：插件热重载 / 宿主重启后进度不丢 */
function reportStoreDir() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-task-progress')
}

function loadReports() {
  const map = new Map()
  try {
    const raw = readFileSync(join(reportStoreDir(), 'reports.json'), 'utf8')
    const obj = JSON.parse(raw)
    if (obj && typeof obj === 'object') {
      for (const [id, rep] of Object.entries(obj)) {
        if (!rep || typeof rep !== 'object') continue
        const percent = Number(rep.percent)
        if (!Number.isFinite(percent)) continue
        map.set(id, {
          percent: clampPercent(percent),
          stage: typeof rep.stage === 'string' ? rep.stage : '',
          note: typeof rep.note === 'string' ? rep.note : '',
          done: rep.done === true,
          at: Number.isFinite(Number(rep.at)) ? Number(rep.at) : Date.now(),
        })
      }
    }
  } catch {}
  return map
}

function saveReports(reports) {
  try {
    const dir = reportStoreDir()
    mkdirSync(dir, { recursive: true })
    const obj = {}
    for (const [id, rep] of reports) obj[id] = rep
    writeFileSync(join(dir, 'reports.json'), JSON.stringify(obj), 'utf8')
  } catch {}
}

export function apply(ctx, config) { // eslint-disable-line no-unused-vars
  /** sessionId -> { percent, stage, note, done, at } */
  const reports = loadReports()
  /** sessionId -> { seq, derived } */
  const cache = new Map()

  registerReportTool(ctx, reports)
  registerRoute(ctx, reports, cache)
  registerPrompt(ctx)

  // 会话销毁时清掉缓存，避免 id 复用后串数据
  try {
    ctx.on('session/disposed', (session) => {
      const id = typeof session?.id === 'string' ? session.id : ''
      if (id) {
        cache.delete(id)
        reports.delete(id)
      }
    })
  } catch {}

  info(ctx, `loaded v${VERSION}`)
}

/* ------------------------------------------------------------------ *
 * 系统提示：告诉每个会话里的模型主动调用 report_progress
 * ------------------------------------------------------------------ */

const PROMPT_TEXT =
  '## 任务进度面板（DSH 内置 HUD）\n' +
  '用户界面右上角有一个实时「任务进度」面板，数据来自工具 report_progress。' +
  '执行任何需要多轮操作的任务（写代码、调试、重构、逆向分析、部署、排查等）时：\n' +
  '1. 收到任务、真正动手前先调用一次 report_progress：percent 给起始值（如 5），stage=当前阶段短语，note=一句话说明要做什么。\n' +
  '2. 每完成一个关键阶段/关键步骤，立刻再次调用 report_progress：percent 递增（如 20→45→70），stage 换成新阶段，note 写清刚完成什么。\n' +
  '3. 全部收尾时调用 report_progress 并设 done=true（percent 自动按 100 处理）。\n' +
  'percent 必须单调递增，禁止原地不动；report_progress 是给用户看实时进度的唯一通道，不调用它用户就看不到任何百分比。' +
  '单步即可完成的小任务可以省略。'

function registerPrompt(ctx) {
  try {
    if (typeof ctx.inject !== 'function') return
    ctx.inject(['systemPrompt'], (child) => {
      try {
        const dispose = child.systemPrompt.section({
          name: 'dsh-task-progress:report-progress',
          order: child.systemPrompt.getSectionOrder('TOOLS_SDK'),
          text: PROMPT_TEXT,
          retirement: 'The task progress panel instructions no longer apply.',
        })
        if (typeof child.effect === 'function') {
          child.effect(() => dispose, 'dsh-task-progress: system prompt section')
        }
      } catch (error) {
        warn(ctx, `系统提示注入失败: ${errorText(error)}`)
      }
    })
  } catch (error) {
    warn(ctx, `systemPrompt 服务不可用: ${errorText(error)}`)
  }
}

/* ------------------------------------------------------------------ *
 * 模型工具：report_progress
 * ------------------------------------------------------------------ */

function registerReportTool(ctx, reports) {
  const tool = {
    name: TOOL_NAME,
    host: 'independent',
    description:
      '向用户界面的「任务进度」面板实时上报当前任务的完成百分比。开始一项多步骤任务时调用一次（例如 percent=5），' +
      '每完成一个关键步骤或阶段就更新一次（百分比递增），全部收尾时用 done=true。' +
      '界面会用大号百分比数字、进度条、当前阶段与说明展示给用户。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['percent'],
      properties: {
        percent: {
          type: 'number',
          description: '当前任务完成度百分比（0-100），例如 10、45、80',
        },
        stage: {
          type: 'string',
          description: '当前阶段名称，一句短语，如「分析需求」「编写代码」「运行测试」',
        },
        note: {
          type: 'string',
          description: '一句话说明现在在做什么或刚完成了什么',
        },
        done: {
          type: 'boolean',
          description: '任务是否已全部完成；true 时界面显示 100% 完成态',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'percent'],
        properties: {
          ok: { type: 'boolean' },
          percent: { type: 'number' },
          stage: { type: 'string' },
          done: { type: 'boolean' },
        },
      },
      render(_args, value) {
        const stage = value.stage ? ` · ${value.stage}` : ''
        const done = value.done ? ' · 已完成' : ''
        return [{ type: 'text', text: `任务进度已更新：${value.percent}%${stage}${done}` }]
      },
    },
    async execute(args, exec) {
      const raw = Number(args?.percent)
      const done = args?.done === true
      const percent = done ? 100 : clampPercent(raw)
      const stage = typeof args?.stage === 'string' ? clipText(args.stage, 60) : ''
      const note = typeof args?.note === 'string' ? clipText(args.note, 200) : ''
      const sessionId = exec?.agent?.session?.id
      if (typeof sessionId === 'string' && sessionId) {
        reports.set(sessionId, { percent, stage, note, done, at: Date.now() })
        saveReports(reports)
      }
      return { ok: true, percent, stage, done }
    },
  }

  try {
    if (typeof ctx.inject !== 'function') {
      warn(ctx, 'ctx.inject 不可用，跳过 report_progress 注册')
      return
    }
    ctx.inject(['tools'], (child) => {
      try {
        child.effect(
          () => child.tools.register(tool),
          'dsh-task-progress: report_progress tool',
        )
      } catch (error) {
        warn(ctx, `report_progress 注册失败: ${errorText(error)}`)
      }
    })
  } catch (error) {
    warn(ctx, `tools 服务不可用: ${errorText(error)}`)
  }
}

/* ------------------------------------------------------------------ *
 * HTTP 路由
 * ------------------------------------------------------------------ */

function registerRoute(ctx, reports, cache) {
  const handler = (req, res) => handleHttp(ctx, reports, cache, req, res)
  try {
    if (typeof ctx.inject !== 'function') {
      warn(ctx, 'ctx.inject 不可用，跳过 HTTP 路由')
      return
    }
    ctx.inject(['webServer'], (child) => {
      try {
        child.effect(
          () => child.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, auth: 'anonymous', handler }),
          'dsh-task-progress: http route',
        )
      } catch (error) {
        warn(ctx, `HTTP 路由注册失败: ${errorText(error)}`)
      }
    })
  } catch (error) {
    warn(ctx, `webServer 服务不可用: ${errorText(error)}`)
  }
}

async function handleHttp(ctx, reports, cache, req, res) {
  try {
    if (!isLoopback(req)) return sendJson(res, 403, { ok: false, error: 'loopback only' })
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'GET only' })
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname.slice(ROUTE_PREFIX.length) || '/'

    if (path === '/state' || path === '/api/state' || path === '/') {
      const sessionId = url.searchParams.get('sessionId') || undefined
      if (url.searchParams.get('client') === '1') {
        // 客户端 HUD 每次轮询都带 client=1，宿主据此确认 HUD 真的在页面里跑起来了
        clientSeenAt = Date.now()
        clientRequests += 1
      }
      const diag = url.searchParams.get('diag')
      if (diag) {
        const text = clipText(diag, 800)
        clientDiag = { at: Date.now(), text }
        try {
          const parsed = JSON.parse(text)
          const cid =
            typeof parsed?.cid === 'string' && parsed.cid ? parsed.cid : 'anon'
          clientDiags.set(cid, { at: Date.now(), ...parsed })
        } catch {}
      }
      return sendJson(res, 200, await collectState(ctx, reports, cache, sessionId))
    }
    if (path === '/debug') {
      const details = await collectDetails(ctx, reports, cache)
      return sendJson(res, 200, {
        ok: true,
        version: VERSION,
        time: Date.now(),
        clientDiag,
        clients: [...clientDiags.values()],
        sessions: details.map((it) => ({
          id: it.id,
          running: it.derived.running,
          turn: it.derived.turn,
          step: it.derived.step,
          lastTool: it.derived.lastTool,
          lastEventAt: it.derived.lastEventAt,
          lastEventType: it.derived.lastEventType,
          todos: it.derived.todos.length,
          report: it.report,
        })),
      })
    }
    return sendJson(res, 404, { ok: false, error: 'not found' })
  } catch (error) {
    return sendJson(res, 500, { ok: false, error: errorText(error) })
  }
}

/* ------------------------------------------------------------------ *
 * 状态聚合
 * ------------------------------------------------------------------ */

async function collectState(ctx, reports, cache, sessionId) {
  const details = await collectDetails(ctx, reports, cache)
  const matched = sessionId ? details.filter((it) => it.id === sessionId) : []
  const best = matched.length > 0 ? matched[0] : pickBest(details)
  const d = best?.derived ?? freshDerived()
  const report = best?.report ?? null
  const todos = Array.isArray(d.todos) ? d.todos : []
  const counts = countTodos(todos)

  let percent = null
  if (report?.done) percent = 100
  else if (report && Number.isFinite(report.percent)) percent = clampPercent(report.percent)
  else if (counts.total > 0) percent = Math.round((counts.completed / counts.total) * 100)

  const done =
    report?.done === true ||
    (counts.total > 0 && counts.completed === counts.total && !d.running)
  if (done) percent = 100

  const currentTodo = todos.find((t) => t.status === 'in_progress') ?? null
  const liveStage =
    d.running && typeof d.step === 'number' && d.step > 0
      ? `第 ${d.step} 步${d.lastTool ? ` · ${d.lastTool}` : ''}`
      : null
  const stage = report?.stage || currentTodo?.content || liveStage
  const note = report?.note || null

  return {
    ok: true,
    version: VERSION,
    time: Date.now(),
    sessionId: best?.id ?? null,
    running: d.running === true,
    percent,
    done,
    stage,
    note,
    staleReport: best?.stale === true,
    todos,
    counts,
    turn: d.turn,
    step: d.step,
    lastTool: d.lastTool,
    lastToolArgs: d.lastToolArgs,
    lastToolAt: d.lastToolAt,
    toolCount: d.toolCount,
    lastEventAt: d.lastEventAt,
    sessionCount: details.length,
    sessionListError: lastSessionListError,
    clientSeenAt,
    clientRequests,
    clientDiag,
  }
}

async function collectDetails(ctx, reports, cache) {
  const items = []
  for (const session of listSessions(ctx)) {
    try {
      const id = typeof session?.id === 'string' ? session.id : String(session?.id ?? '')
      if (!id) continue
      const derived = await deriveSession(session, cache)
      const rawReport = reports.get(id) ?? null
      // 新一轮 turn 开始后，上一轮遗留的上报立即失效（否则新任务会一直显示旧的 100%）
      const stale = !!(rawReport && derived.turnStartedAt > 0 && rawReport.at < derived.turnStartedAt)
      const report = stale ? null : rawReport
      items.push({ id, derived, report, stale, running: derived.running, lastEventAt: derived.lastEventAt })
    } catch (error) {
      warn(ctx, `会话 ${session?.id} 状态读取失败: ${errorText(error)}`)
    }
  }
  return items
}

function pickBest(items) {
  const active = items.filter((it) => it.running || it.lastEventAt > 0 || it.report)
  let best = null
  for (const it of active) {
    if (!best) {
      best = it
      continue
    }
    if (it.running !== best.running) {
      if (it.running) best = it
      continue
    }
    if ((it.lastEventAt ?? 0) > (best.lastEventAt ?? 0)) best = it
  }
  return best
}

let lastSessionListError = null
/** 客户端 HUD 自检：页面里 HUD 每次轮询带 client=1，这里记录最后一次与累计次数 */
let clientSeenAt = 0
let clientRequests = 0
let clientDiag = null
const clientDiags = new Map()

function listSessions(ctx) {
  try {
    const store = ctx.sessions
    if (!store || typeof store.list !== 'function') {
      lastSessionListError = `ctx.sessions 不可用 (${typeof store})`
      return []
    }
    const list = store.list()
    lastSessionListError = null
    return Array.isArray(list) ? list : []
  } catch (error) {
    lastSessionListError = errorText(error)
    return []
  }
}

/* ------------------------------------------------------------------ *
 * 会话事件 → 派生状态（增量）
 * ------------------------------------------------------------------ */

function freshDerived() {
  return {
    running: false,
    turnStartedAt: 0,
    turn: null,
    step: null,
    lastTool: null,
    lastToolArgs: '',
    lastToolAt: null,
    toolCount: 0,
    todos: [],
    lastEventAt: 0,
    lastEventType: null,
  }
}

async function deriveSession(session, cache) {
  const id = session.id
  const seq = Number(session.seq) || 0
  let entry = cache.get(id)
  if (!entry || entry.seq > seq) {
    entry = { seq: 0, derived: freshDerived() }
    cache.set(id, entry)
  }
  if (entry.seq < seq && typeof session.readEvents === 'function') {
    const events = await session.readEvents(entry.seq)
    for (const event of events ?? []) applyEvent(entry.derived, event)
    entry.seq = seq
  }
  return entry.derived
}

function applyEvent(d, event) {
  if (!event || typeof event !== 'object') return
  const type = event.type
  const data = event.data ?? {}
  const time = Number.isFinite(event.time) ? event.time : Date.now()

  switch (type) {
    case 'turn/start':
      d.running = true
      d.turnStartedAt = time
      d.turn = numeric(data.turn)
      d.step = 0
      break
    case 'turn/end':
      d.running = false
      break
    case 'step/start':
      d.step = numeric(data.step)
      break
    case 'tool/call':
      d.lastTool = typeof data.name === 'string' ? data.name : d.lastTool
      d.lastToolArgs = typeof data.arguments === 'string' ? clipText(data.arguments, 140) : ''
      d.lastToolAt = time
      d.toolCount += 1
      break
    case 'todo/write':
      d.todos = normalizeTodos(data.todos)
      break
    default:
      break
  }
  d.lastEventAt = time
  d.lastEventType = typeof type === 'string' ? type : d.lastEventType
}

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

function normalizeTodos(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item.content
    const content = clipText(typeof raw === 'string' ? raw : String(raw ?? ''), 120)
    const st = item.status
    const status = st === 'completed' || st === 'in_progress' ? st : 'pending'
    if (content) out.push({ content, status })
    if (out.length >= 40) break
  }
  return out
}

function countTodos(todos) {
  let completed = 0
  let inProgress = 0
  let pending = 0
  for (const t of todos) {
    if (t.status === 'completed') completed += 1
    else if (t.status === 'in_progress') inProgress += 1
    else pending += 1
  }
  return { total: todos.length, completed, inProgress, pending }
}

function clampPercent(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10))
}

function numeric(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function clipText(value, max) {
  const s = String(value ?? '')
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function isLoopback(req) {
  const address = req?.socket?.remoteAddress
  return (
    address === undefined ||
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1'
  )
}

function sendJson(res, status, value) {
  try {
    const body = JSON.stringify(value)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
    })
    res.end(body)
  } catch {
    try {
      res.destroy()
    } catch {}
  }
}

function info(ctx, message) {
  try {
    ctx.logger?.info?.(`dsh-task-progress: ${message}`)
  } catch {}
}

function warn(ctx, message) {
  try {
    ctx.logger?.warn?.(`dsh-task-progress: ${message}`)
  } catch {}
}
