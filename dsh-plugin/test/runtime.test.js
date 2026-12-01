import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import test from 'node:test'
import {
  reservePort,
  resolveLaunch,
  stopChild,
  waitForHealth,
} from '../lib/runtime.js'

test('resolveLaunch prefers an explicit Helios binary', () => {
  const launch = resolveLaunch({ HELIOS_KANBAN_BIN: './target/release/server' })
  assert.match(launch.command, /target\/release\/server$/)
  assert.deepEqual(launch.args, [])
})

test('reservePort returns an available loopback port', async () => {
  const port = await reservePort()
  assert.ok(Number.isInteger(port))
  assert.ok(port > 0)
  assert.ok(port <= 65_535)
})

test('waitForHealth accepts a healthy Helios endpoint', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/api/health' ? 200 : 404)
    res.end()
  })
  const port = await reservePort()
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve))
  try {
    await waitForHealth(`http://127.0.0.1:${port}`, { timeoutMs: 2_000 })
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('waitForHealth fails when the child is no longer running', async () => {
  await assert.rejects(
    waitForHealth('http://127.0.0.1:1', {
      timeoutMs: 2_000,
      isRunning: () => false,
    }),
    /exited before becoming healthy/,
  )
})

test('stopChild terminates a running process', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  })
  await stopChild(child, 1_000)
  assert.notEqual(child.signalCode, null)
})
