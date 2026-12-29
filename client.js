window.__ModuleLoader__.load({
  id: 'dsh-persistent-jobs',
  factory: function (require) {
    'use strict'
    var React = require('react')
    var h = React.createElement
    var API = '/api/dsh-persistent-jobs'

    function fmtDur(ms) {
      if (!isFinite(ms) || ms < 0) return '-'
      var s = Math.floor(ms / 1000)
      var d = Math.floor(s / 86400), hh = Math.floor(s % 86400 / 3600)
      var mm = Math.floor(s % 3600 / 60), ss = s % 60
      if (d) return d + 'd ' + hh + 'h'
      if (hh) return hh + 'h ' + mm + 'm'
      if (mm) return mm + 'm ' + ss + 's'
      return ss + 's'
    }
    var COLORS = { running: '#2e9e5b', starting: '#d99a16', stopping: '#d99a16',
      completed: '#4a90d9', failed: '#d9534f', stopped: '#888', unknown: '#b07cc6' }

    function Panel() {
      var st = React.useState({ jobs: [], error: null, loading: true })
      var state = st[0], setState = st[1]
      var op = React.useState(false), open = op[0], setOpen = op[1]
      var sel = React.useState(null), selected = sel[0], setSelected = sel[1]
      var lg = React.useState(''), log = lg[0], setLog = lg[1]
      var cf = React.useState(null), confirmId = cf[0], setConfirmId = cf[1]
      var nw = React.useState(Date.now()), now = nw[0], setNow = nw[1]

      var refresh = React.useCallback(function () {
        return fetch(API + '/jobs?limit=20', { credentials: 'same-origin' })
          .then(function (r) {
            return r.json().catch(function () { return {} }).then(function (d) {
              if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status))
              return d
            })
          })
          .then(function (d) { setState({ jobs: d.jobs || [], error: d.error || null, loading: false }) })
          .catch(function (e) { setState(function (p) { return { jobs: p.jobs, error: String(e.message || e), loading: false } }) })
      }, [])

      React.useEffect(function () {
        refresh()
        var poll = setInterval(refresh, open ? 2000 : 5000)
        var tick = setInterval(function () { setNow(Date.now()) }, 1000)
        return function () { clearInterval(poll); clearInterval(tick) }
      }, [open, refresh])

      React.useEffect(function () {
        if (!open || !selected) return
        var alive = true
        var load = function () {
          fetch(API + '/jobs/' + encodeURIComponent(selected) + '/logs?bytes=16384',
            { credentials: 'same-origin' })
            .then(function (r) { return r.json() })
            .then(function (d) { if (alive) setLog(d.text || '') })
            .catch(function () {})
        }
        load(); var t = setInterval(load, 2000)
        return function () { alive = false; clearInterval(t) }
      }, [open, selected])

      function stop(id) {
        fetch(API + '/jobs/' + encodeURIComponent(id) + '/stop', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ confirm: true }),
        }).then(function () { setConfirmId(null); refresh() })
          .catch(function (e) { setState(function (p) { return { jobs: p.jobs, error: String(e), loading: false } }) })
      }

      var running = state.jobs.filter(function (j) {
        return j.status === 'running' || j.status === 'starting'
      }).length

      var box = {
        position: 'fixed', right: 16, bottom: 16, zIndex: 9999, pointerEvents: 'auto',
        fontFamily: 'var(--dsw-font-family, system-ui, sans-serif)', fontSize: 13,
        color: 'var(--dsw-alias-label-primary, #1a1a1a)',
        background: 'var(--dsw-alias-bg-layer-1, #fff)',
        border: '1px solid var(--dsw-alias-border-l2, #ddd)', borderRadius: 12,
        boxShadow: '0 8px 28px rgba(0,0,0,.18)', width: open ? 380 : 'auto',
        maxWidth: 'calc(100vw - 32px)',
      }
      var btn = { cursor: 'pointer', border: 'none', background: 'none', color: 'inherit', font: 'inherit' }

      var header = h('button', {
        style: Object.assign({}, btn, { display: 'flex', gap: 8, alignItems: 'center',
          padding: '8px 12px', width: '100%', fontWeight: 600 }),
        onClick: function () { setOpen(!open) },
        title: 'Persistent jobs',
      }, h('span', { style: { width: 8, height: 8, borderRadius: '50%',
          background: running ? COLORS.running : '#aaa', display: 'inline-block' } }),
        'Persistent Jobs' + (running ? ' · ' + running + ' running' : ''),
        h('span', { style: { marginLeft: 'auto', opacity: .6 } }, open ? '▾' : '▴'))

      if (!open) return h('div', { style: box }, header)

      var rows = state.jobs.map(function (j) {
        var end = j.result && j.result.finishedAt ? Date.parse(j.result.finishedAt) : now
        var dur = fmtDur(end - Date.parse(j.createdAt))
        var active = j.status === 'running' || j.status === 'starting' || j.status === 'stopping'
        return h('div', { key: j.id, style: { padding: '8px 12px',
            borderTop: '1px solid var(--dsw-alias-border-l1, #eee)' } },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
            h('span', { style: { width: 8, height: 8, borderRadius: '50%', flex: 'none',
              background: COLORS[j.status] || '#aaa' } }),
            h('button', { style: Object.assign({}, btn, { fontWeight: 600, textAlign: 'left',
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
              onClick: function () { setSelected(selected === j.id ? null : j.id); setLog('') } },
              j.name || j.profile || j.id),
            h('span', { style: { marginLeft: 'auto', opacity: .75, flex: 'none' } },
              j.status + ' · ' + dur),
            active && (confirmId === j.id
              ? h('span', { style: { flex: 'none' } },
                  h('button', { style: Object.assign({}, btn, { color: '#d9534f', fontWeight: 700 }),
                    onClick: function () { stop(j.id) } }, 'Confirm stop'),
                  h('button', { style: btn, onClick: function () { setConfirmId(null) } }, 'Cancel'))
              : h('button', { style: Object.assign({}, btn, { color: '#d9534f', flex: 'none' }),
                  onClick: function () { setConfirmId(j.id) } }, 'Stop'))),
          selected === j.id && h('pre', { style: {
              margin: '8px 0 2px', padding: 8, maxHeight: 180, overflow: 'auto',
              whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 11,
              fontFamily: 'var(--dsw-font-family-code, monospace)',
              background: 'var(--dsw-alias-bg-layer-2, #f5f5f5)', borderRadius: 8 } },
            log || '(no output yet)'))
      })

      return h('div', { style: box }, header,
        state.error && h('div', { style: { padding: '4px 12px 8px', color: '#d9534f' } },
          state.error),
        !state.jobs.length && !state.error && h('div',
          { style: { padding: '4px 12px 10px', opacity: .7 } },
          state.loading ? 'Loading…' : 'No persistent jobs yet. Ask the agent to start a configured profile.'),
        h('div', { style: { maxHeight: '55vh', overflow: 'auto' } }, rows))
    }

    return {
      name: 'dsh-persistent-jobs',
      inject: ['slots'],
      apply: function (ctx) {
        ctx.slots.inject('shell.overlay', function () {
          return ctx.slots.register(
            { name: 'shell.overlay', id: 'dsh-persistent-jobs-panel', order: 900 },
            Panel)
        })
      },
    }
  },
})
