/* dsh-sidebar-peek · 行为测试
 *
 * 不启动 DSH，只造一个长得像侧边栏的假页面（56px 窄栏 + data-sidebar-toggle + aria-expanded），
 * 把 client.js 真加载进去，然后用真的鼠标事件走一遍。
 * 跑法：node test/run.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLIENT = path.resolve(HERE, '..', 'client.js')

/* Playwright 不写死任何机器路径：环境变量 → DSH 桌面 profile → 本地 node_modules。
   2026-11-13 小问改（发布包装）：原来写死 C:/Users/<某人>/…，开源后别人跑不了。 */
async function loadPlaywright() {
  const candidates = []
  if (process.env.SIDEBAR_PEEK_PLAYWRIGHT) candidates.push(process.env.SIDEBAR_PEEK_PLAYWRIGHT)
  candidates.push(
    pathToFileURL(path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'playwright', 'index.mjs')).href,
  )
  candidates.push('playwright')
  for (const c of candidates) {
    try {
      const mod = await import(c)
      if (mod && mod.chromium) return mod
    } catch {
      /* 试下一个 */
    }
  }
  console.error('[dsh-sidebar-peek] 找不到 Playwright。装一个（npm i playwright），或用环境变量 SIDEBAR_PEEK_PLAYWRIGHT 指向它的 index.mjs。')
  process.exit(1)
}

const { chromium } = await loadPlaywright()

const MOCK = `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;font:13px system-ui}
  #grid{display:grid;grid-template-columns:56px 1fr;height:100vh}
  #sb{width:56px;height:100vh;background:#171b20;overflow:hidden;transition:width .15s}
  #tg{width:32px;height:32px;margin:10px;background:#2a3138;border:0;color:#cfe;cursor:pointer}
  #inner{padding:10px;color:#9fb;white-space:nowrap}
  #main{height:100vh;background:#0d1014}
</style></head><body>
<div id="grid">
  <aside id="sb">
    <button id="tg" data-sidebar-toggle>≡</button>
    <div id="inner">会话 · 文件 · 设置</div>
  </aside>
  <main id="main"></main>
</div>
<script>
  const tg = document.getElementById('tg'), sb = document.getElementById('sb'), grid = document.getElementById('grid')
  window.__toggles = 0
  window.__open = false
  tg.addEventListener('click', () => {
    window.__toggles++
    window.__open = !window.__open
    sb.style.width = window.__open ? '280px' : '56px'
    grid.style.gridTemplateColumns = window.__open ? '280px 1fr' : '56px 1fr'
    // 窄窗口下这个根自己就是 aria-modal 抽屉，这里模拟一下
    if (window.__modalRoot) sb.setAttribute('aria-modal', window.__open ? 'true' : 'false')
  })
  window.__expanded = () => window.__open
  window.__setModalRoot = (v) => { window.__modalRoot = v }
  // 模拟真菜单的两个基本行为：按 Esc 关、点空白关
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') document.querySelectorAll('[data-test-menu]').forEach((n) => n.remove())
  })
  document.addEventListener('pointerdown', (e) => {
    document.querySelectorAll('[data-test-menu]').forEach((n) => { if (!n.contains(e.target)) n.remove() })
  })
</script></body></html>`

const b = await chromium.launch({ channel: 'msedge', headless: true })
const page = await b.newPage({ viewport: { width: 1200, height: 800 } })
const errs = []
page.on('pageerror', (e) => errs.push(String(e)))
await page.setContent(MOCK, { waitUntil: 'load' })

/* 假装是 DSH 的模块加载器 */
await page.addScriptTag({
  content: `window.__loaded = [];
    window.__ModuleLoader__ = { load: (m) => { window.__loaded.push(m) } }`,
})

await page.addScriptTag({ path: CLIENT })
await page.evaluate(() => {
  const m = window.__loaded[0]
  window.__plugin = m.factory(() => ({}))
  window.__plugin.apply({})
})

const sleep = (ms) => page.waitForTimeout(ms)
const expanded = () => page.evaluate(() => window.__expanded())
const toggles = () => page.evaluate(() => window.__toggles)
const inspect = () => page.evaluate(() => ({
  rootWidth: window.__plugin.__peek.state.root ? Math.round(window.__plugin.__peek.state.root.getBoundingClientRect().width) : null,
  hasToggle: !!window.__plugin.__peek.state.toggle,
}))

const results = []
const check = (name, pass, extra = '') => {
  results.push({ name, pass, extra })
  console.log(`${pass ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`)
}

/* 0. 认出来了没有 */
await sleep(150)
const info = await inspect()
check('找到了开关和侧边栏', info.hasToggle && info.rootWidth === 56, JSON.stringify(info))

/* 1. 悬停窄栏 → 自己出来 */
await page.mouse.move(28, 400)
await sleep(400)
check('悬停窄栏 → 展开', await expanded())

/* 2. 离开 → 自己缩回 */
await page.mouse.move(900, 400)
await sleep(600)
check('鼠标离开 → 缩回', !(await expanded()))

/* 3. 悬停一下就走（不到延迟）→ 不该弹 */
const before = await toggles()
await page.mouse.move(28, 500)
await sleep(40)
await page.mouse.move(900, 500)
await sleep(400)
check('划过去不到 90ms → 不弹', (await toggles()) === before && !(await expanded()))

/* 4. 用户自己点开的（手比悬停快），鼠标离开不许收 */
await page.mouse.move(900, 300)
await sleep(300)
await page.mouse.move(26, 26) // 开关按钮的正中
await page.mouse.down()
await page.mouse.up()
await sleep(120)
const userOpened = await expanded()
await page.mouse.move(900, 300)
await sleep(600)
check('用户自己点开的 → 离开不收', userOpened && (await expanded()), 'userOpened=' + userOpened)

/* 5. 用户点收回之后，鼠标原地不动 → 不许又弹出来 */
await page.mouse.move(26, 26)
await sleep(60)
await page.mouse.down()
await page.mouse.up()
await sleep(600)
check('用户点了收回 → 原地别乱弹', !(await expanded()))

/* 6. 离开再回来 → 恢复悬停呼出 */
await page.mouse.move(900, 400)
await sleep(300)
await page.mouse.move(28, 400)
await sleep(400)
check('离开后再悬停 → 又能呼出', await expanded())

/* 7. 有模态框的时候不收回 */
await page.evaluate(() => {
  const d = document.createElement('div')
  d.id = 'modal'
  d.setAttribute('aria-modal', 'true')
  d.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.2)'
  document.body.appendChild(d)
})
await page.mouse.move(900, 300)
await sleep(600)
check('有模态框 → 不收回', await expanded())
await page.evaluate(() => document.getElementById('modal').remove())
await page.mouse.move(28, 300)
await sleep(200)
await page.mouse.move(900, 300)
await sleep(600)
check('模态框关掉后 → 能收回', !(await expanded()))

/* 8. 输入框有焦点时不收回 */
await page.mouse.move(28, 300)
await sleep(400)
await page.evaluate(() => {
  const i = document.createElement('input')
  i.id = 'inp'
  document.getElementById('inner').appendChild(i)
  i.focus()
})
await page.mouse.move(900, 300)
await sleep(600)
check('正在输入 → 不收回', await expanded())
await page.evaluate(() => document.getElementById('inp').remove())
await page.mouse.move(900, 300)
await sleep(600)

/* 9. 窄窗口：侧边栏自己带着 aria-modal，不能被自己挡住收不回去 */
await page.evaluate(() => window.__setModalRoot(true))
await page.mouse.move(28, 400)
await sleep(400)
const narrowOpen = await expanded()
await page.mouse.move(900, 400)
await sleep(600)
check('窄窗口（自己是 aria-modal）→ 照样能收回', narrowOpen && !(await expanded()))

/* 10. 二级菜单：点「更多」之后鼠标移到弹出的菜单上，侧边栏不许缩 */
await page.evaluate(() => window.__setModalRoot(false))
await page.mouse.move(28, 400)
await sleep(400)
// 点一下侧边栏里的东西（模拟点「更多」），紧接着菜单从旁边弹出来
await page.mouse.move(28, 200)
await page.mouse.down()
await page.mouse.up()
await page.evaluate(() => {
  const m = document.createElement('div')
  m.id = 'menu'
  m.setAttribute('role', 'menu')
  m.style.cssText = 'position:fixed;left:70px;top:180px;width:180px;height:140px;background:#222;z-index:9999'
  document.body.appendChild(m)
})
await page.mouse.move(150, 240) // 鼠标走到菜单上
await sleep(900)
check('鼠标移到二级菜单上 → 侧边栏不收', await expanded())

// 菜单关掉、鼠标也不在侧边栏 → 该收了
await page.evaluate(() => document.getElementById('menu').remove())
await page.mouse.move(900, 240)
await sleep(800)
check('二级菜单关掉 → 才收回去', !(await expanded()))

/* 11. 二级菜单就算没有 role 属性，也不许缩（靠"鼠标停在浮层上"兜底） */
await page.mouse.move(28, 400)
await sleep(400)
await page.mouse.move(28, 200)
await page.mouse.down()
await page.mouse.up()
await page.evaluate(() => {
  const m = document.createElement('div')
  m.id = 'menu2'
  // 故意不给 role，模拟"DSH 哪天换了写法"
  m.style.cssText = 'position:fixed;left:70px;top:180px;width:180px;height:140px;background:#222;z-index:9999'
  document.body.appendChild(m)
})
await page.mouse.move(150, 240)
await sleep(1500) // 超过 clickHold(1.2s)，证明不是靠"刚点过"撑住的
check('无 role 的浮层也不收（靠位置兜底）', await expanded())
await page.evaluate(() => document.getElementById('menu2').remove())
await page.mouse.move(900, 240)
await sleep(800)
check('浮层关掉 → 收回去', !(await expanded()))

/* 12. 最狠的一种：菜单没 role、z-index 也低、只是落在侧边栏右边那一条带子里
       —— 前面三招全认不出来，只剩"位置"这一招 */
await page.mouse.move(28, 400)
await sleep(400)
await page.mouse.move(28, 200)
await page.mouse.down()
await page.mouse.up()
await page.evaluate(() => {
  const m = document.createElement('div')
  m.id = 'menu3'
  m.style.cssText = 'position:absolute;left:300px;top:180px;width:200px;height:160px;background:#333;z-index:1'
  document.body.appendChild(m)
})
await page.mouse.move(380, 250) // 侧边栏右边 100px 处
await sleep(1600) // 超过 clickHold(1.2s)，只剩"那条带子"在撑着
check('菜单落在侧边栏右边的带子里 → 也不收', await expanded())
await page.evaluate(() => document.getElementById('menu3').remove())
await page.mouse.move(1000, 250) // 走到聊天区
await sleep(800)
check('走到聊天区 → 收回去', !(await expanded()))

/* 13. 菜单开着、但鼠标彻底挪走（也不点）→ 侧边栏要收，菜单也要跟着消失 */
await page.mouse.move(28, 400)
await sleep(400)
await page.mouse.move(28, 200)
await page.mouse.down()
await page.mouse.up()
await page.evaluate(() => {
  const m = document.createElement('div')
  m.id = 'menu4'
  m.setAttribute('role', 'menu')
  m.setAttribute('data-test-menu', '')
  m.style.cssText = 'position:fixed;left:70px;top:180px;width:180px;height:140px;background:#222;z-index:9999'
  document.body.appendChild(m)
})
await page.mouse.move(150, 240) // 停在菜单上 → 都不动
await sleep(500)
const held = await expanded()
await page.mouse.move(1000, 620) // 彻底挪走
await sleep(1400)
const menuGone = await page.evaluate(() => !document.getElementById('menu4'))
check('鼠标停在菜单上 → 侧边栏收住', held)
check('鼠标彻底走开 → 侧边栏收回', !(await expanded()))
check('鼠标彻底走开 → 菜单也消失（不留在左上角）', menuGone)

/* 14. 鼠标离开菜单、人还在侧边栏那一片 → 菜单也该消失 */
await page.mouse.move(28, 400)
await sleep(400)
await page.mouse.move(28, 200)
await page.mouse.down()
await page.mouse.up()
await page.evaluate(() => {
  const m = document.createElement('div')
  m.id = 'menu5'
  m.setAttribute('role', 'menu')
  m.setAttribute('data-test-menu', '')
  m.style.cssText = 'position:fixed;left:70px;top:180px;width:180px;height:140px;background:#222;z-index:9999'
  document.body.appendChild(m)
})
await page.mouse.move(150, 240)
await sleep(300)
const menuShown = await page.evaluate(() => !!document.getElementById('menu5'))
await page.mouse.move(300, 600) // 离开菜单，但还在侧边栏右边那一片
await sleep(900)
const menu5Gone = await page.evaluate(() => !document.getElementById('menu5'))
check('菜单弹出来了', menuShown)
check('鼠标离开菜单 → 菜单立刻消失', menu5Gone)

/* 15. 关掉悬停开关 → 不再呼出；重新打开 → 恢复 */
await page.mouse.move(900, 400)
await sleep(1600) // 等过 holdUntil(1200ms)，确保回到收起
const swOn = await page.evaluate(() => window.__plugin.__peek.enabled())
check('默认开关是开的', swOn === true)
await page.evaluate(() => window.__plugin.__peek.setEnabled(false))
await sleep(300)
await page.mouse.move(28, 400)
await sleep(600)
check('关掉开关后悬停 → 不呼出', !(await expanded()))
await page.evaluate(() => window.__plugin.__peek.setEnabled(true))
await sleep(300)
await page.mouse.move(900, 400)
await sleep(400)
await page.mouse.move(28, 400)
await sleep(500)
check('重新打开后悬停 → 又能呼出', await expanded())
await page.mouse.move(900, 400)
await sleep(1600)

check('页面没有报错', errs.length === 0, errs.join(' | ').slice(0, 200))

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
await b.close()
process.exit(failed.length ? 1 : 0)
