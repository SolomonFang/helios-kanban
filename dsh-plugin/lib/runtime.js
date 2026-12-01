import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(import.meta.url)

export function resolveLaunch(env = process.env) {
  if (env.HELIOS_KANBAN_BIN) {
    return { command: path.resolve(env.HELIOS_KANBAN_BIN), args: [] }
  }
  return {
    command: process.execPath,
    args: [require.resolve('helios-kanban/bin/cli.js')],
  }
}

export async function reservePort() {
  const server = net.createServer()
  server.unref()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('Could not allocate a local port for Helios Kanban')
  }
  const { port } = address
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
  })
  return port
}

export async function waitForHealth(url, options = {}) {
  const {
    signal,
    timeoutMs = 120_000,
    isRunning = () => true,
  } = options
  const deadline = Date.now() + timeoutMs
  let lastError

  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('Helios Kanban startup was cancelled')
    if (!isRunning()) throw lastError ?? new Error('Helios Kanban exited before becoming healthy')
    try {
      const response = await fetch(`${url}/api/health`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(2_000),
      })
      if (response.ok) return
      lastError = new Error(`Health check returned HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await delay(500)
  }
  throw new Error(`Timed out waiting for Helios Kanban: ${lastError?.message ?? 'no response'}`)
}

export async function stopChild(child, timeoutMs = 5_000) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  let timer
  const graceful = await Promise.race([
    exited.then(() => true),
    new Promise(resolve => {
      timer = setTimeout(() => resolve(false), timeoutMs)
    }),
  ])
  clearTimeout(timer)
  if (!graceful) child.kill('SIGKILL')
  await exited
}

export class HeliosProcess {
  constructor(logger = console) {
    this.logger = logger
    this.state = 'stopped'
    this.url = null
    this.error = null
    this.child = null
    this.stopping = false
    this.controller = new AbortController()
    this.startPromise = null
  }

  snapshot() {
    return { state: this.state, url: this.url, error: this.error }
  }

  start() {
    if (!this.startPromise) this.startPromise = this.run()
    return this.startPromise
  }

  async run() {
    this.state = 'starting'
    this.error = null
    try {
      const port = await reservePort()
      if (this.stopping) return
      const launch = resolveLaunch()
      this.url = `http://127.0.0.1:${port}`
      this.child = spawn(launch.command, launch.args, {
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: String(port),
          BACKEND_PORT: String(port),
          VK_OPEN_BROWSER: 'false',
        },
        stdio: ['ignore', 'inherit', 'inherit'],
      })
      this.child.once('error', error => {
        this.error = error.message
      })
      this.child.once('exit', (code, signal) => {
        if (this.stopping) return
        this.state = 'error'
        this.error = this.error ?? `Helios Kanban exited (code=${code}, signal=${signal})`
      })
      await waitForHealth(this.url, {
        signal: this.controller.signal,
        isRunning: () => Boolean(this.child?.pid)
          && this.child.exitCode === null
          && this.child.signalCode === null,
      })
      if (this.stopping) return
      this.state = 'ready'
      this.logger.info(`Helios Kanban is available at ${this.url}`)
    } catch (error) {
      await stopChild(this.child)
      if (this.stopping) return
      this.state = 'error'
      this.error = this.error ?? error.message
      this.logger.error(`Failed to start Helios Kanban: ${this.error}`)
    }
  }

  async stop() {
    this.stopping = true
    this.controller.abort()
    await stopChild(this.child)
    await this.startPromise
    this.state = 'stopped'
    this.url = null
  }
}
