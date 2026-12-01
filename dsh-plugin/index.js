import { HeliosProcess } from './lib/runtime.js'

export const name = 'helios-kanban'
export const inject = ['webServer']

export function apply(ctx) {
  const helios = new HeliosProcess(ctx.logger)

  ctx.effect(() => {
    const unregister = ctx.webServer.register({
      kind: 'exact',
      path: '/helios/status',
      handler(req, res) {
        if (req.method !== 'GET') {
          res.writeHead(405, { Allow: 'GET' })
          res.end()
          return
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(JSON.stringify(helios.snapshot()))
      },
    })
    void helios.start()

    return async () => {
      unregister()
      await helios.stop()
    }
  }, 'helios-kanban.process')
}
