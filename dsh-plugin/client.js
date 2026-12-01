window.__ModuleLoader__.load({
  id: 'helios-kanban-dsh',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { useEffect, useState } = React
    const id = 'helios-kanban-dsh'

    function Message({ children, error }) {
      return React.createElement(
        'div',
        {
          role: error ? 'alert' : 'status',
          style: {
            boxSizing: 'border-box',
            height: '100%',
            padding: '24px',
            color: error
              ? 'var(--dsw-alias-state-error-primary)'
              : 'var(--dsw-alias-label-secondary)',
            background: 'var(--dsw-alias-bg-base)',
            fontFamily: 'sans-serif',
            fontSize: '13px',
            lineHeight: 1.6,
            whiteSpace: 'pre-wrap',
          },
        },
        children,
      )
    }

    function HeliosBody() {
      const [snapshot, setSnapshot] = useState({ state: 'starting' })

      useEffect(() => {
        let active = true
        let timer
        const load = async () => {
          try {
            const response = await fetch('/helios/status', { cache: 'no-store' })
            if (!response.ok) throw new Error(`Status request failed: HTTP ${response.status}`)
            const next = await response.json()
            if (!active) return
            setSnapshot(next)
            if (next.state === 'starting') timer = setTimeout(load, 750)
          } catch (error) {
            if (active) setSnapshot({ state: 'error', error: error.message })
          }
        }
        void load()
        return () => {
          active = false
          clearTimeout(timer)
        }
      }, [])

      if (snapshot.state === 'ready' && snapshot.url) {
        return React.createElement('iframe', {
          title: 'Helios Kanban',
          src: snapshot.url,
          allow: 'clipboard-read; clipboard-write',
          sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads',
          style: {
            display: 'block',
            width: '100%',
            height: '100%',
            minHeight: 0,
            border: 0,
            background: 'white',
          },
        })
      }
      if (snapshot.state === 'error') {
        return React.createElement(
          Message,
          { error: true },
          `Helios Kanban could not start.\n${snapshot.error ?? 'Unknown error'}\n\nRestart the DSH profile to try again.`,
        )
      }
      return React.createElement(Message, null, 'Starting Helios Kanban…')
    }

    function PanelIcon({ size }) {
      return React.createElement(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        React.createElement('rect', { x: 1.5, y: 2, width: 3, height: 12, rx: 1, fill: 'currentColor', opacity: 0.45 }),
        React.createElement('rect', { x: 6.5, y: 2, width: 3, height: 8, rx: 1, fill: 'currentColor', opacity: 0.7 }),
        React.createElement('rect', { x: 11.5, y: 2, width: 3, height: 10, rx: 1, fill: 'currentColor' }),
      )
    }

    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: id,
      }, HeliosBody)), 'helios-kanban.main')
      ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id,
        order: 20,
        label: () => 'Helios Kanban',
      }, PanelIcon)), 'helios-kanban.navigation')
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id,
        kind: 'helios-kanban',
        keepMounted: true,
        title: () => 'Helios Kanban',
        guide: [{
          id: 'open',
          order: 40,
          title: () => 'Helios Kanban',
          description: () => 'Manage projects, tasks, coding agents and diffs',
        }],
      }), 'helios-kanban.type')
      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: id,
      }, HeliosBody)), 'helios-kanban.body')
    }

    const inject = ['slots', 'layout', 'sidebarRightTabs']
    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
