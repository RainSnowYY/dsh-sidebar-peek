/**
 * dsh-sidebar-peek —— 侧边栏悬停呼出（服务端）
 *
 * 只干一件事：收浏览器那边发来的一行诊断，写在 `~/.dsh/dsh-sidebar-peek.log`。
 * 为什么要有它：这个插件的行为全在浏览器里，出错时我看不到控制台。
 * 有了这行日志，下次"还是缩回去"我就能直接翻日志，知道当时鼠标在哪、认出了什么。
 *
 * 不碰文件、不碰网络、不占端口以外的任何东西。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-sidebar-peek'
export const inject = ['webServer']

const VERSION = '0.1.3'
const LOG = path.join(os.homedir(), '.dsh', 'dsh-sidebar-peek.log')
const MAX = 256 * 1024

function append(line) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true })
    try {
      if (fs.statSync(LOG).size > MAX) fs.writeFileSync(LOG, '')
    } catch {}
    fs.appendFileSync(LOG, line + '\n')
  } catch {}
}

export function apply(ctx) {
  ctx.inject(['webServer'], (scope) => {
    const handler = (req, res) => {
      let raw = ''
      let closed = false
      const finish = (code) => {
        if (closed) return
        closed = true
        try {
          res.statusCode = code
          res.end()
        } catch {}
      }
      req.on('data', (c) => {
        if (closed) return
        raw += c
        if (raw.length > 8000) {
          /* 评审 2026-11-14：超长时以前只 destroy 请求，'end' 不触发、响应一直不结束。
             现在先回 413 再销毁，连接不会悬着。 */
          finish(413)
          try {
            req.destroy()
          } catch {}
        }
      })
      req.on('end', () => {
        const at = new Date().toISOString().replace('T', ' ').slice(0, 19)
        append(at + ' ' + raw.replace(/\s+/g, ' ').slice(0, 2000))
        finish(204)
      })
      req.on('error', () => finish(400))
    }
    scope.effect(
      () => scope.webServer.register({ kind: 'exact', path: '/plugins/dsh-sidebar-peek/log', handler }),
      'dsh-sidebar-peek: log',
    )
  })
}

export { VERSION, LOG }
