// Фейковый «портал» для тестов с настоящим SDK. На сервере (node) SDK 3.x ходит через axios
// (http-адаптер; к https-адресу через прокси axios строит CONNECT-туннель, так что подменить
// сеть прокси из окружения нельзя). Поэтому подменяем адаптер по умолчанию у ТОГО ЖЕ экземпляра
// axios, что импортирует SDK: SDK создаёт свои клиенты через axios.create, и адаптер из
// axios.defaults достаётся им всем — и клиенту портала, и клиенту сервера авторизации (рефреш).
// Подменный адаптер отправляет запрос на локальный http-сервер 127.0.0.1, сохранив исходный хост
// в заголовке. Наружу ничего не уходит.

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface SeenRequest { method: string, host: string, path: string, body: string }
export type Answer = (r: SeenRequest) => { status: number, body: unknown }

export interface FakePortal {
  seen: SeenRequest[]
  /** Направить все запросы SDK на этот сервер; ответ — `answer`. Снимается `restore()`. */
  intercept: (answer: Answer) => void
  restore: () => void
  close: () => Promise<void>
}

// Минимальный срез axios, который нам нужен (своей зависимости axios у приложения нет).
interface AxiosConfigLike { baseURL?: string, url?: string, headers: { set: (k: string, v: string) => void }, proxy?: unknown }
interface AxiosLike {
  defaults: { adapter: unknown }
  getAdapter: (name: string) => (config: AxiosConfigLike) => Promise<unknown>
}

/** Экземпляр axios, который видит SDK: ESM-вход пакета axios рядом с @bxshefby/b24jssdk. */
async function sdkAxios(): Promise<AxiosLike> {
  const require = createRequire(import.meta.url)
  const sdkEntry = require.resolve('@bxshefby/b24jssdk')
  const axiosPkg = createRequire(sdkEntry).resolve('axios/package.json')
  return (await import(pathToFileURL(join(dirname(axiosPkg), 'index.js')).href)).default as AxiosLike
}

/** Полный адрес запроса axios (как buildFullPath: baseURL + относительный url). */
function fullUrl(c: AxiosConfigLike): URL {
  const url = c.url ?? ''
  if (/^https?:\/\//i.test(url) || !c.baseURL) return new URL(url)
  return new URL(`${c.baseURL.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`)
}

export async function startFakePortal(): Promise<FakePortal> {
  const axios = await sdkAxios()
  const httpAdapter = axios.getAdapter('http')
  const originalAdapter = axios.defaults.adapter
  const seen: SeenRequest[] = []
  let answer: Answer = () => ({ status: 500, body: { error: 'no answer set' } })

  const server: Server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => {
      body += c
    })
    req.on('end', () => {
      const r = { method: req.method ?? '', host: String(req.headers['x-original-host'] ?? ''), path: req.url ?? '', body }
      seen.push(r)
      const a = answer(r)
      res.writeHead(a.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(a.body))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const restore = () => {
    axios.defaults.adapter = originalAdapter
  }
  return {
    seen,
    intercept(a) {
      answer = a
      seen.length = 0
      axios.defaults.adapter = (config: AxiosConfigLike) => {
        const target = fullUrl(config)
        config.headers.set('x-original-host', target.host)
        return httpAdapter({ ...config, baseURL: undefined, url: `${base}${target.pathname}${target.search}`, proxy: false })
      }
    },
    restore,
    close: () => {
      restore()
      return new Promise<void>(resolve => server.close(() => resolve()))
    }
  }
}
