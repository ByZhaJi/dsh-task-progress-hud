#!/usr/bin/env node
/**
 * dsh-task-progress-hud 一键发布脚本
 *
 * 环境变量（按需）：
 *   GH_TOKEN    GitHub PAT，classic 需 repo 权限 / fine-grained 需 Contents+Administration 读写
 *   NPM_TOKEN   npm granular token，需 publish 权限
 *   NPM_OTP     npm 账号开了 2FA 时的 6 位动态码（可选）
 *   NPM_BIN     自定义 npm 入口（默认自动找 npm-cli.js）
 *
 * 命令：
 *   node publish.mjs              全流程：GitHub 建仓上传 → npm publish → 市场 PR
 *   node publish.mjs --github     只发 GitHub
 *   node publish.mjs --npm        只发 npm
 *   node publish.mjs --market     只给 awesome-dsh-plugin 提市场 PR（要求仓库满 1 天）
 *   node publish.mjs --dry        只打印将要做的事
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'

const ROOT = dirname(fileURLToPath(import.meta.url))
const API = 'https://api.github.com'
const OWNER_TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || ''
const NPM_TOKEN = process.env.NPM_TOKEN || ''
const NPM_OTP = process.env.NPM_OTP || ''
const REPO = process.env.REPO_NAME || 'dsh-task-progress-hud'
const MARKET_REPO = 'awesome-dsh-plugin/awesome-dsh-plugin'
const MARKET_BRANCH = 'add-plugin-dsh-task-progress-hud'

const args = new Set(process.argv.slice(2))
const DRY = args.has('--dry')
const ALL = args.size === 0 || (args.size === 1 && DRY)
const DO_GITHUB = ALL || args.has('--github')
const DO_NPM = ALL || args.has('--npm')
const DO_MARKET = ALL || args.has('--market')

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const FILES = ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'package.json', 'README.md', 'LICENSE', '.gitignore', 'publish.mjs', 'CHANGELOG.md']

function log(step, msg) {
  console.log(`[${step}] ${msg}`)
}

async function gh(method, path, body, allow404 = false) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'dsh-task-progress-hud-publisher',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 404 && allow404) return { ok: false, status: 404, data: null }
  const text = await res.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!res.ok) {
    const err = new Error(`GitHub ${method} ${path} -> ${res.status}: ${typeof data === 'string' ? data.slice(0, 200) : JSON.stringify(data).slice(0, 300)}`)
    err.status = res.status
    err.data = data
    throw err
  }
  return { ok: true, status: res.status, data }
}

/* ---------------- GitHub：建仓 + 上传全量文件 ---------------- */
async function publishGithub() {
  if (!OWNER_TOKEN) throw new Error('缺少 GH_TOKEN')
  const { data: user } = await gh('GET', '/user')
  const login = user.login
  log('github', `token 属于 ${login}`)

  // 1. 仓库
  const existing = await gh('GET', `/repos/${login}/${REPO}`, undefined, true)
  if (existing.ok) {
    log('github', `仓库已存在：${login}/${REPO}`)
  } else {
    if (DRY) { log('github', `[dry] 将创建仓库 ${login}/${REPO}`); return { login, done: false } }
    await gh('POST', '/user/repos', {
      name: REPO,
      description: pkg.description,
      private: false,
      has_wiki: false,
      has_projects: false,
      auto_init: false,
    })
    log('github', `已创建仓库 ${login}/${REPO}`)
  }

  // 2. 把 package.json 里的仓库地址改成真实 owner
  const repoUrl = `https://github.com/${login}/${REPO}`
  let dirty = false
  if (pkg.homepage !== `${repoUrl}#readme`) { pkg.homepage = `${repoUrl}#readme`; dirty = true }
  if (pkg.repository?.url !== `git+${repoUrl}.git`) { pkg.repository = { type: 'git', url: `git+${repoUrl}.git` }; dirty = true }
  if (pkg.bugs?.url !== `${repoUrl}/issues`) { pkg.bugs = { url: `${repoUrl}/issues` }; dirty = true }
  if (dirty) {
    writeFileSync(join(ROOT, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8')
    log('github', '已把 package.json 的 homepage/repository/bugs 指向真实仓库')
  }

  if (DRY) { log('github', '[dry] 将上传文件：' + FILES.join(', ')); return { login, done: false } }

  // 3. 当前 main 分支头（空仓时为 null）
  const refRes = await gh('GET', `/repos/${login}/${REPO}/git/ref/heads/main`, undefined, true)
  const parent = refRes.ok ? refRes.data.object.sha : null

  // 4. blobs → tree → commit → ref
  const entries = []
  for (const f of FILES) {
    const full = join(ROOT, f)
    if (!existsSync(full)) { log('github', `跳过缺失文件 ${f}`); continue }
    const content = readFileSync(full)
    const blob = await gh('POST', `/repos/${login}/${REPO}/git/blobs`, { content: content.toString('base64'), encoding: 'base64' })
    entries.push({ path: f, mode: '100644', type: 'blob', sha: blob.data.sha })
  }
  const tree = await gh('POST', `/repos/${login}/${REPO}/git/trees`, { tree: entries })
  const commit = await gh('POST', `/repos/${login}/${REPO}/git/commits`, {
    message: `release: v${pkg.version}`,
    tree: tree.data.sha,
    parents: parent ? [parent] : [],
  })
  if (parent) await gh('PATCH', `/repos/${login}/${REPO}/git/refs/heads/main`, { sha: commit.data.sha, force: true })
  else await gh('POST', `/repos/${login}/${REPO}/git/refs`, { ref: 'refs/heads/main', sha: commit.data.sha })
  log('github', `已提交 ${commit.data.sha.slice(0, 7)}（${entries.length} 个文件）到 ${login}/${REPO}@main`)

  // 5. 仓库元信息
  await gh('PATCH', `/repos/${login}/${REPO}`, {
    description: pkg.description,
    homepage: repoUrl,
    topics: ['deepseek-harness', 'dsh', 'dsh-plugin', 'task-progress', 'hud', 'progress'],
  }).catch((e) => log('github', `topics 设置失败（忽略）：${e.message}`))

  log('github', `仓库地址 ${repoUrl}`)
  return { login, done: true }
}

/* ---------------- npm publish ---------------- */
function findNpmCli() {
  if (process.env.NPM_BIN) return process.env.NPM_BIN
  const candidates = [
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  for (const c of candidates) if (existsSync(c)) return c
  return null
}

function publishNpm() {
  if (!NPM_TOKEN) throw new Error('缺少 NPM_TOKEN')
  if (DRY) { log('npm', `[dry] 将发布 ${pkg.name}@${pkg.version}`); return }
  const npmCli = findNpmCli()
  if (!npmCli) throw new Error('找不到 npm-cli.js，请设置 NPM_BIN')
  const rc = join(tmpdir(), `dsh-task-progress-npmrc-${process.pid}`)
  writeFileSync(rc, `registry=https://registry.npmjs.org/\n//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n`, { mode: 0o600 })
  try {
    const argv = [npmCli, 'publish', '--access', 'public', ...(NPM_OTP ? ['--otp', NPM_OTP] : [])]
    execFileSync(process.execPath, argv, {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, NODE_AUTH_TOKEN: NPM_TOKEN, NPM_CONFIG_USERCONFIG: rc },
    })
    log('npm', `已发布 ${pkg.name}@${pkg.version}`)
  } finally {
    try { writeFileSync(rc, '') } catch {}
  }
}

/* ---------------- 插件市场：awesome-dsh-plugin 提 PR ---------------- */
function marketYaml(login) {
  const url = `https://github.com/${login}/${REPO}`
  const en = 'Adds a live task-progress HUD to the top-right corner of the DSH Web UI: the model reports percent, stage and note through the bundled report_progress tool (or the todo list is used as a fallback), showing a large percentage, progress bar, current stage and todo list for the session you are viewing, persisted across restarts.'
  const zh = '在 DSH Web 界面右上角显示实时任务进度 HUD：模型通过内置 report_progress 工具上报百分比、阶段和说明（也可按 todo 清单自动推导），显示大号百分比、进度条、当前阶段与 TODO 列表，自动跟随当前查看的会话，重启后进度不丢。'
  return [
    `url: ${url}`,
    `name: ${login}/${REPO}`,
    'category: ui',
    'description:',
    `  en: ${JSON.stringify(en)}`,
    `  zh: ${JSON.stringify(zh)}`,
    '',
  ].join('\n')
}

async function publishMarket() {
  if (!OWNER_TOKEN) throw new Error('缺少 GH_TOKEN')
  const { data: user } = await gh('GET', '/user')
  const login = user.login
  const yamlPath = `data/plugins/${login}__${REPO}.yml`

  // 仓库必须满 1 天（市场的硬性自动检查）
  const repoInfo = await gh('GET', `/repos/${login}/${REPO}`, undefined, true)
  if (repoInfo.ok) {
    const ageH = (Date.now() - new Date(repoInfo.data.created_at).getTime()) / 3600000
    log('market', `仓库已存在 ${ageH.toFixed(1)} 小时`)
    if (ageH < 24) {
      throw new Error(`仓库创建未满 24 小时（当前 ${ageH.toFixed(1)}h），awesome-dsh-plugin 的自动检查会拒绝；请满 24 小时后再跑：node publish.mjs --market`)
    }
  } else {
    throw new Error(`仓库 ${login}/${REPO} 还不存在，先跑 --github`)
  }

  if (DRY) { log('market', `[dry] 将向 ${MARKET_REPO} 提 PR 新增 ${yamlPath}`); return }

  // 1. fork（已 fork 会直接返回）
  const fork = await gh('POST', `/repos/${MARKET_REPO}/forks`, { default_branch_only: true })
  const forkOwner = fork.data.owner.login
  log('market', `fork 目标：${forkOwner}/awesome-dsh-plugin（等待就绪…）`)
  for (let i = 0; i < 30; i++) {
    const r = await gh('GET', `/repos/${forkOwner}/awesome-dsh-plugin`, undefined, true)
    if (r.ok && r.data.default_branch) break
    await new Promise((res) => setTimeout(res, 2000))
  }

  const forkRepo = `${forkOwner}/awesome-dsh-plugin`
  const baseRef = await gh('GET', `/repos/${forkRepo}/git/ref/heads/main`)
  const baseSha = baseRef.data.object.sha

  // 2. 建分支
  try {
    await gh('POST', `/repos/${forkRepo}/git/refs`, { ref: `refs/heads/${MARKET_BRANCH}`, sha: baseSha })
    log('market', `已建分支 ${MARKET_BRANCH} @ ${baseSha.slice(0, 7)}`)
  } catch (e) {
    log('market', `分支已存在，复用：${e.message}`)
  }

  // 3. 写入 YAML（blob → tree → commit → 更新分支 ref）
  const blob = await gh('POST', `/repos/${forkRepo}/git/blobs`, { content: marketYaml(login), encoding: 'utf8' })
  const tree = await gh('POST', `/repos/${forkRepo}/git/trees`, { base_tree: baseSha, tree: [{ path: yamlPath, mode: '100644', type: 'blob', sha: blob.data.sha }] })
  const commit = await gh('POST', `/repos/${forkRepo}/git/commits`, {
    message: `Add ${login}/${REPO}`,
    tree: tree.data.sha,
    parents: [baseSha],
  })
  await gh('PATCH', `/repos/${forkRepo}/git/refs/heads/${MARKET_BRANCH}`, { sha: commit.data.sha, force: true })
  log('market', `已提交 ${commit.data.sha.slice(0, 7)} → ${yamlPath}`)

  // 4. 提 PR
  const pr = await gh('POST', `/repos/${MARKET_REPO}/pulls`, {
    title: `Add ${login}/${REPO}`,
    head: `${forkOwner}:${MARKET_BRANCH}`,
    base: 'main',
    body: [
      `Add **${login}/${REPO}** (category: ui).`,
      '',
      '---',
      '',
      '**What it does** — a live task-progress HUD in the top-right corner of the DSH Web UI. The model calls the bundled `report_progress` tool to report `percent` / `stage` / `note` / `done`; the plugin also derives progress from `todo_write` and session events when the tool is not called. The HUD follows the session you are looking at, persists reports to disk, and needs zero external dependencies.',
      '',
      '**Why ui** — it is purely a UI overlay on the session view.',
    ].join('\n'),
  })
  log('market', `PR 已创建：${pr.data.html_url}`)
  return pr.data.html_url
}

/* ---------------- 主流程 ---------------- */
const results = {}
try {
  if (DO_GITHUB) results.github = await publishGithub()
  if (DO_NPM) publishNpm()
  if (DO_MARKET) results.market = await publishMarket()
  console.log('\n发布流程结束：', JSON.stringify(results, null, 2))
} catch (e) {
  console.error('\n发布中断：', e.message)
  process.exitCode = 1
}
