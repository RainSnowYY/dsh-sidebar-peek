/**
 * dsh-sidebar-peek —— 侧边栏悬停呼出（客户端）
 *
 * 想要的效果（他 11-13 晚上说的）：
 *   收起侧边栏之后，把鼠标放到左边那一条上 → 侧边栏自己出来；
 *   鼠标在里面的时候它不缩回去，里面什么都能点；
 *   鼠标离开侧边栏区域 → 它自己缩回去。
 *
 * 怎么做到的（没有改 DSH 一行代码）：
 *   侧边栏收起后是一条 56px 的窄栏，里面那个开关按钮带 `data-sidebar-toggle`，
 *   展开/收起的状态靠宽度判断（按钮身上没有 `aria-expanded`，见下方实测注释）。所以这里只做三件事：
 *     1. 找到那条窄栏（从按钮往上量几何，不认 class 名——class 带哈希，升级就变）
 *     2. 鼠标进来 → 替用户点一下那个官方开关
 *     3. 鼠标离开 → 再点一下，收回去
 *
 * 三条自律：
 *   1. **只收回自己展开的**。用户自己点开的侧边栏，鼠标划过去不会给他关掉。
 *   2. 有弹窗/有输入焦点的时候不收回——不然他一打字，边栏没了。
 *   3. 两次切换之间留间隔。太快会跟收起的动画打架，看着像抽搐。
 */

window.__ModuleLoader__.load({
  id: 'dsh-sidebar-peek',
  factory() {
    const CFG = {
      railMax: 100, // 收起时窄栏的宽度上限（实测 56）
      openMin: 180, // 展开后至少这么宽（实测 280 左右）
      frameMax: 560, // 再宽就不是侧边栏了，往上一层的框架
      enterDelay: 90, // 悬停多久才呼出
      leaveDelay: 260, // 离开多久才收回
      clickHold: 1200, // 点过东西之后，至少再等这么久才收（让人走到二级菜单上）
      menuBand: 280, // 点过东西之后，侧边栏右边这么宽的一条带子算"还在看菜单"
      menuGrace: 5000, // 这条带子保护多久
      minGap: 450, // 两次切换的最小间隔
      pollMs: 1000, // 找不到元素时多久再试
    }

    const state = {
      toggle: null,
      root: null,
      expandedByUs: false,
      enterTimer: 0,
      leaveTimer: 0,
      waitTimer: 0,
      waitTries: 0,
      holdUntil: 0, // 点过东西之后，到这个时刻之前都不收
      clickGraceUntil: 0, // 点过东西之后，"菜单那条带子"保护到什么时候
      pointer: { x: -1, y: -1 },
      dismissTimer: 0,
      lastPopupCheck: 0,
      lastToggleAt: 0,
      suppressed: false, // 用户刚自己收起来，鼠标没离开前别再弹
      expandTries: 0,
      installed: false,
      switchEl: null, // 窄栏上那个"关掉悬停"的小开关（0.1.1 加的）
      hoverEnabled: true, // 悬停呼出开没开（内存里这份才是权威，见 enabled()）
    }

    const now = () => Date.now()

    /* ---------------- 关掉悬停的开关（0.1.1） ----------------
       有人不喜欢"鼠标一划过去就弹出来"，所以留一个开关。
       状态记在 localStorage（dsh-sidebar-peek.enabled，'0' 才是关），
       不写文件、不碰 DSH 配置；关掉之后悬停不再呼出，但那个开关按钮还在窄栏上，
       随时能点回来。 */
    const ENABLED_KEY = 'dsh-sidebar-peek.enabled'

    /* 内存里的 state.hoverEnabled 才是权威；localStorage 只是"下次打开还记得"。
       有的环境没有 localStorage（比如测试的 about:blank 页面），那就只在内存里生效，
       功能不受影响。 */
    function loadEnabled() {
      try {
        state.hoverEnabled = localStorage.getItem(ENABLED_KEY) !== '0'
      } catch {
        state.hoverEnabled = true
      }
    }

    function enabled() {
      return state.hoverEnabled
    }

    function setEnabled(v) {
      state.hoverEnabled = !!v
      try {
        localStorage.setItem(ENABLED_KEY, v ? '1' : '0')
      } catch {}
      if (!v) {
        // 关掉：如果侧边栏是我们悬停展开的，先把它收回，再撤掉监听
        if (state.root) {
          if (!isCollapsed() && state.expandedByUs) {
            state.expandedByUs = false
            toggleSidebar()
          }
          detach(state.root)
          state.root = null
        }
      }
      renderSwitch()
      scan() // 立刻按新状态重扫：开 → 挂监听，关 → 不挂
    }

    /* 窄栏上那个开关按钮：插在官方 toggle 按钮的正下方，只占一小条。 */
    function ensureSwitch() {
      if (!state.toggle || state.switchEl) return
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.setAttribute('data-sidebar-peek-switch', '')
      btn.style.cssText = [
        'display:block',
        'width:40px',
        'height:20px',
        'margin:2px auto 8px',
        'padding:0',
        'border:1px solid rgba(128,128,128,0.35)',
        'border-radius:10px',
        'background:rgba(128,128,128,0.12)',
        'color:inherit',
        'font:12px/18px system-ui',
        'cursor:pointer',
        'text-align:center',
      ].join(';')
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        setEnabled(!enabled())
        report('switch', { enabled: enabled() })
      })
      try {
        state.toggle.insertAdjacentElement('afterend', btn)
      } catch {
        return
      }
      state.switchEl = btn
      renderSwitch()
    }

    function renderSwitch() {
      const el = state.switchEl
      if (!el) return
      const on = enabled()
      el.title = on ? '悬停呼出：开（点一下关掉）' : '悬停呼出：关（点一下打开）'
      el.textContent = on ? '◉ 悬停' : '○ 悬停'
      el.style.opacity = on ? '0.72' : '0.34'
    }

    /* ---------------- 找到那两样东西 ---------------- */

    function findByGeometry(toggle) {
      let el = toggle
      let best = null
      for (let i = 0; i < 7; i++) {
        el = el.parentElement
        if (!el || el === document.body) break
        const b = el.getBoundingClientRect()
        if (!b.width) continue
        if (b.width > CFG.frameMax) break
        if (b.left > 8) continue // 不贴着左边，不是侧边栏
        const isRail = b.width > 32 && b.width <= CFG.railMax
        const isOpen = b.width >= CFG.openMin && b.width <= CFG.frameMax
        if (isRail || isOpen) best = el
      }
      return best
    }

    function isCollapsed() {
      const t = state.toggle
      if (!t) return true
      // 实测：这个按钮身上只有 aria-label 描述"点了会怎样"，没有 aria-expanded。
      // 所以状态主要靠量宽度（收起 56px / 展开 280px 左右）。
      const a = t.getAttribute('aria-expanded')
      if (a === 'false') return true
      if (a === 'true') return false
      const b = state.root && state.root.getBoundingClientRect()
      return !b || b.width <= CFG.railMax
    }

    /* ---------------- 切换 ---------------- */

    function toggleSidebar() {
      if (!state.toggle || !state.toggle.isConnected) return false
      const t = now()
      if (t - state.lastToggleAt < CFG.minGap) return false
      state.lastToggleAt = t
      try {
        state.toggle.click() // 走官方那条路，状态和持久化都由 DSH 自己管
      } catch {
        return false
      }
      return true
    }

    function expand() {
      if (!isCollapsed()) return
      if (state.suppressed) return
      if (state.root && !state.root.matches(':hover')) return
      if (toggleSidebar()) {
        state.expandedByUs = true
        state.expandTries = 0
        return
      }
      // 被"两次切换的间隔"挡住了：等一下再来，别就这么算了
      if (state.expandTries < 3) {
        state.expandTries++
        setTimeout(expand, 140)
      }
    }

    /** 侧边栏外面这会儿有没有展开着的菜单 / 弹层。
     *  二级菜单是挂在 body 上的（portal），鼠标移过去的一瞬间侧边栏会收到 pointerleave——
     *  这就是他报的那个 bug：菜单一出来，侧边栏先缩回去了。
     *  所以只要外面还开着这种层，就不收。 */
    function popupOpen() {
      const sel =
        '[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"],[aria-modal="true"],[data-popper-placement]'
      let nodes
      try {
        nodes = document.querySelectorAll(sel)
      } catch {
        return false
      }
      for (const n of nodes) {
        if (state.root && (n === state.root || state.root.contains(n))) continue
        const r = n.getBoundingClientRect()
        if (r.width > 4 && r.height > 4) return true
      }
      return false
    }

    /** 鼠标底下那个东西，是不是"浮起来的一层"（菜单、弹层、浮窗）。
     *  这是不认 role 的兜底：万一 DSH 哪天把 role="menu" 去掉了，这条还能认出来。 */
    function overlayUnderPointer() {
      const { x, y } = state.pointer
      if (x < 0 || y < 0) return false
      let el = null
      try {
        el = document.elementFromPoint(x, y)
      } catch {
        return false
      }
      if (!el) return false
      if (state.root && state.root.contains(el)) return true
      let n = el
      for (let i = 0; i < 8 && n && n !== document.body; i++, n = n.parentElement) {
        const cs = getComputedStyle(n)
        if ((cs.position === 'fixed' || cs.position === 'absolute') && Number(cs.zIndex || 0) >= 30) return true
      }
      return false
    }

    /** 点过侧边栏里的东西之后，鼠标多半是往右边那条二级菜单上走。
     *  这一段带子里不管底下是什么（有没有 role、有没有 z-index）都不收——
     *  这是最后一层兜底，认的是"位置"，不是任何属性。 */
    function inMenuBand() {
      if (now() >= state.clickGraceUntil) return false
      if (!state.root) return false
      const r = state.root.getBoundingClientRect()
      const { x, y } = state.pointer
      if (x < 0 || y < 0) return false
      return x >= r.left && x <= r.right + CFG.menuBand && y <= window.innerHeight
    }

    /** 鼠标**正停在**某个浮层上吗（侧边栏里那个不算）。
     *  注意：不能写成"只要外面有菜单开着就不收"——他打开菜单后干脆把鼠标挪走、
     *  也不点，菜单自己不会关，结果侧边栏和菜单一起卡住（20:5x 他报的）。
     *  所以只认"鼠标现在就在菜单上"，挪走了就照收。 */
    function popupUnderPointer() {
      const { x, y } = state.pointer
      if (x < 0 || y < 0) return false
      const sel =
        '[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"],[aria-modal="true"],[data-popper-placement]'
      let nodes
      try {
        nodes = document.querySelectorAll(sel)
      } catch {
        return false
      }
      for (const n of nodes) {
        if (state.root && (n === state.root || state.root.contains(n))) continue
        const r = n.getBoundingClientRect()
        if (r.width < 4 || r.height < 4) continue
        if (x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6) return true
      }
      return false
    }

    /** 把还挂着的浮层关掉。
     *  为什么要它：侧边栏一收，菜单的锚点就没了，portal 会把菜单甩到窗口左上角——
     *  他 20:5x 看到的"菜单还在、跑到左上角"就是这个。
     *  先按 Esc（菜单基本都认），再补一次"点空白"（有的库只认 pointerdown）。 */
    function dismissPopups() {
      if (!popupOpen()) return
      try {
        for (const type of ['keydown', 'keyup']) {
          document.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }))
        }
      } catch {}
      setTimeout(() => {
        if (!popupOpen()) return
        try {
          for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
            const ev = type.startsWith('pointer')
              ? new PointerEvent(type, { bubbles: true, cancelable: true })
              : new MouseEvent(type, { bubbles: true, cancelable: true })
            document.body.dispatchEvent(ev)
          }
        } catch {}
      }, 140)
    }

    /** 收一次。返回 false 表示"现在不能收"，交给外面的循环再试。 */
    function collapse() {
      if (isCollapsed()) return true
      if (!state.expandedByUs) return true // 只收自己开的
      if (popupUnderPointer()) return false // 鼠标正停在菜单上
      if (overlayUnderPointer()) return false // 鼠标正停在某个浮层上
      if (inMenuBand()) return false // 刚点过东西，鼠标还在菜单那一条带子里
      if (now() < state.holdUntil) return false // 刚点过东西，给他时间走到菜单上
      if (busy()) return false
      if (!toggleSidebar()) return false
      state.expandedByUs = false
      report('collapse')
      // 收起之后菜单没有锚点了，留着就会飘到左上角——当场关掉
      dismissPopups()
      return true
    }

    /** 留一行诊断在 ~/.dsh/dsh-sidebar-peek.log（失败就算了，不影响手感） */
    function report(what, extra) {
      try {
        const r = state.root && state.root.getBoundingClientRect()
        const body = JSON.stringify({
          what,
          x: Math.round(state.pointer.x),
          y: Math.round(state.pointer.y),
          root: r ? { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width) } : null,
          popup: popupOpen(),
          overlay: overlayUnderPointer(),
          band: inMenuBand(),
          graced: now() < state.clickGraceUntil,
          ...(extra || {}),
        })
        fetch('/plugins/dsh-sidebar-peek/log', { method: 'POST', body, keepalive: true }).catch(() => {})
      } catch {}
    }

    /** 离开之后不是"立刻收"，是"等到能收的时候收"：鼠标挪开菜单了就收，最多等 5 秒。
     *  等不到就记一行日志，别让侧边栏永远卡在展开状态（20:5x 的教训）。 */
    function watchLeave() {
      clearTimeout(state.waitTimer)
      if (!state.root) return
      if (state.root.matches(':hover')) return
      if (collapse()) return
      if (state.waitTries++ < 25) {
        state.waitTimer = setTimeout(watchLeave, 200)
      } else {
        report('giveup')
      }
    }

    /** 这时候别收：有别的模态框 / 正在输入 / 正在拖东西
     *  注意：窄窗口下侧边栏**自己**就是个 aria-modal 抽屉，得把自己排除掉，
     *  不然它永远收不回去。 */
    function busy() {
      const modals = document.querySelectorAll('[aria-modal="true"]')
      for (const m of modals) {
        if (state.root && (m === state.root || state.root.contains(m))) continue
        return true
      }
      const a = document.activeElement
      if (a && state.root && state.root.contains(a)) {
        const tag = (a.tagName || '').toLowerCase()
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || a.isContentEditable) return true
      }
      if (document.body && document.body.getAttribute('data-dragging') === 'true') return true
      return false
    }

    /* ---------------- 事件 ---------------- */

    function onEnter() {
      clearTimeout(state.leaveTimer)
      clearTimeout(state.waitTimer) // 正等着收的那一次作废
      state.enterTimer = setTimeout(() => {
        if (!state.root || !state.root.matches(':hover')) return
        expand()
      }, CFG.enterDelay)
    }

    function onLeave() {
      clearTimeout(state.enterTimer)
      state.suppressed = false
      state.expandTries = 0
      state.waitTries = 0
      clearTimeout(state.waitTimer)
      if (isCollapsed()) return
      state.leaveTimer = setTimeout(watchLeave, CFG.leaveDelay)
    }

    /** 用户自己点了那个开关：尊重他，鼠标离开之前不再自动弹 */
    function onPointerDown(e) {
      // 点过东西就多给一点时间：他多半是在往新弹出来的二级菜单上走
      state.holdUntil = now() + CFG.clickHold
      state.clickGraceUntil = now() + CFG.menuGrace
      if (!state.toggle || !state.toggle.contains(e.target)) return
      state.suppressed = true
      clearTimeout(state.enterTimer)
      // 展开由他自己点火，收回的账也归他：别让离开时把"他打开的"收掉
      state.expandedByUs = false
    }

    /* ---------------- 装上 ---------------- */

    function attach(node) {
      node.addEventListener('pointerenter', onEnter)
      node.addEventListener('pointerleave', onLeave)
      node.addEventListener('pointerdown', onPointerDown, true)
      // 触屏：没有 hover，给一次轻点把手感补上
      node.addEventListener('touchstart', () => {
        if (isCollapsed()) expand()
      }, { passive: true })
    }

    function detach(node) {
      if (!node) return
      node.removeEventListener('pointerenter', onEnter)
      node.removeEventListener('pointerleave', onLeave)
      node.removeEventListener('pointerdown', onPointerDown, true)
    }

    function scan() {
      const toggle = document.querySelector('[data-sidebar-toggle]')
      if (!toggle) return false
      state.toggle = toggle
      ensureSwitch()

      // 关着的时候：不认窄栏、不装悬停；开关按钮还在，随时能点回来
      if (!enabled()) {
        if (state.root) {
          detach(state.root)
          state.root = null
        }
        return true
      }

      if (state.toggle === toggle && state.root && state.root.isConnected) return true

      const root = findByGeometry(toggle)
      if (!root) return true

      if (state.root && state.root !== root) detach(state.root)
      if (state.root !== root) attach(root)

      state.toggle = toggle
      state.root = root
      return true
    }

    function start() {
      if (state.installed) return
      state.installed = true
      loadEnabled() // 先读上次的选择（没有 localStorage 就保持默认开）

      let tries = 0
      const boot = () => {
        if (scan()) return
        tries++
        if (tries === 8) {
          // 只在找不到的时候说一次，不刷屏。真出这事，把这一行发给我。
          try {
            console.warn('[侧边栏悬停] 没找到 [data-sidebar-toggle]，先什么都不做。')
          } catch {}
        }
        setTimeout(boot, CFG.pollMs)
      }
      boot()

      // 切会话、开右栏、换窗口大小都可能把它重建一遍
      try {
        const mo = new MutationObserver(() => scan())
        mo.observe(document.body, { childList: true, subtree: true })
      } catch {}

      // 记着鼠标在哪：判断"是不是停在浮层上"要用
      document.addEventListener(
        'pointermove',
        (e) => {
          state.pointer.x = e.clientX
          state.pointer.y = e.clientY

          // 鼠标离开菜单 → 菜单自己也消失（他要的"挪开就没"）。
          // 每 120ms 才查一次 DOM，别把移动事件干成性能问题。
          const t = now()
          if (t - state.lastPopupCheck < 120) return
          state.lastPopupCheck = t
          if (!popupOpen()) {
            if (state.dismissTimer) {
              clearTimeout(state.dismissTimer)
              state.dismissTimer = 0
            }
            return
          }
          if (popupUnderPointer()) {
            if (state.dismissTimer) {
              clearTimeout(state.dismissTimer)
              state.dismissTimer = 0
            }
            return
          }
          if (!state.dismissTimer) {
            state.dismissTimer = setTimeout(() => {
              state.dismissTimer = 0
              if (popupOpen() && !popupUnderPointer()) dismissPopups()
            }, 450)
          }
        },
        { passive: true },
      )

      setInterval(scan, CFG.pollMs)
    }

    return {
      name: 'dsh-sidebar-peek',
      apply() {
        if (typeof document === 'undefined') return
        if (document.body) start()
        else document.addEventListener('DOMContentLoaded', start, { once: true })
      },
      /* 给它一个能被测试直接捏的把手 */
      __peek: { state, scan, expand, collapse, isCollapsed, enabled, setEnabled },
    }
  },
})
