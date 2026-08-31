/**
 * Browser half of dsh-rtk-plugin.
 *
 * Three seats for one global, persisted preference (choice 1B + 4C):
 *
 *  1. `conversation.input.left` — chip in the composer's tool row, always
 *     visible while typing. Labelled "RTK: On/Off".
 *  2. `settings.general.item` — row in Settings > General.
 *  3. `settings.plugin.item` — card in Settings > Plugins (configurable tab).
 *
 * All three read and write through the host's settings bridge
 * (/api/dsh-rtk/{describe,mutate}), so they stay synchronized with
 * each other, with the persisted document, and with every other session's
 * toggle — one state, globally.
 *
 * CSS ships through one injected stylesheet keyed on `data-plugin-css`.
 * Visual language uses the host's `--dsw-alias-*` tokens.
 *
 * i18n: en, zh, pt via navigator.language.
 *
 * @module dsh-rtk-plugin/client
 */

window.__ModuleLoader__.load({
  id: "dsh-rtk-plugin",
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    var React = require('react')

    var BRIDGE_DESCRIBE = '/api/dsh-rtk/describe'
    var BRIDGE_MUTATE = '/api/dsh-rtk/mutate'

    // i18n dictionaries — 4C: en + zh + pt
    var lang = (typeof navigator !== 'undefined' && navigator.language) ? navigator.language.toLowerCase() : 'en'
    var isZh = lang.indexOf('zh') === 0
    var isPt = lang.indexOf('pt') === 0
    var I18N = isZh ? {
      label: 'RTK',
      title: 'RTK (Token Kompressor)',
      on: '开启',
      off: '关闭',
      enabledOn: 'RTK: 开启',
      enabledOff: 'RTK: 关闭',
      hint: '开启后，模型优先使用 rtk 读取文件、搜索、Git 等操作，节省 token。',
      hintPlugin: '控制 RTK 是否启用及是否拦截 bash 为 rtk。',
      guardLabel: '拦截 Bash',
      guardOn: '拦截开启',
      guardOff: '拦截关闭',
      guardHint: '开启时，单条 bash (grep/ls/cat/git/wc/find) 会被拒绝并提示重试为 rtk。',
      pathLabel: 'RTK 路径',
      pathHint: '可执行文件路径，默认 rtk。设为 /opt/homebrew/bin/rtk 等。',
      pathPlaceholder: 'rtk'
    } : isPt ? {
      label: 'RTK',
      title: 'RTK (Compressor de Tokens)',
      on: 'Ativado',
      off: 'Desativado',
      enabledOn: 'RTK: Ativado',
      enabledOff: 'RTK: Desativado',
      hint: 'Quando ativado, o modelo prefere usar rtk para ler arquivos, buscas, Git e mais, com saida compacta.',
      hintPlugin: 'Controle se o RTK esta ativado e se deve interceptar bash para rtk.',
      guardLabel: 'Interceptar Bash',
      guardOn: 'Interceptacao ativada',
      guardOff: 'Interceptacao desativada',
      guardHint: 'Quando ativado, comandos bash avulsos (grep/ls/cat/git/wc/find) sao negados com instrucao para usar rtk.',
      pathLabel: 'Caminho do RTK',
      pathHint: 'Caminho do binario, padrao rtk. Ex: /opt/homebrew/bin/rtk.',
      pathPlaceholder: 'rtk'
    } : {
      label: 'RTK',
      title: 'RTK (Token Kompressor)',
      on: 'On',
      off: 'Off',
      enabledOn: 'RTK: On',
      enabledOff: 'RTK: Off',
      hint: 'When on, the model prefers rtk for reading files, search, git and more with compact output.',
      hintPlugin: 'Control whether RTK is enabled and whether bash is routed to rtk.',
      guardLabel: 'Guard Bash',
      guardOn: 'Guard on',
      guardOff: 'Guard off',
      guardHint: 'When on, single bash commands (grep/ls/cat/git/wc/find) are denied with a retry as rtk.',
      pathLabel: 'RTK path',
      pathHint: 'Binary path, default rtk. Set to /opt/homebrew/bin/rtk etc.',
      pathPlaceholder: 'rtk'
    }

    // stylesheet
    var CSS = [
      '.rtk-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:14px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));background:transparent;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.6));font-size:12px;line-height:1;cursor:pointer;user-select:none;transition:background-color 120ms ease,color 120ms ease,border-color 120ms ease}',
      '.rtk-chip:hover:not(:disabled){border-color:var(--dsw-alias-border-l2,rgba(0,0,0,.24));color:var(--dsw-alias-label-primary,rgba(0,0,0,.9))}',
      '.rtk-chip.rtk-on{background:var(--dsw-alias-brand-primary,#4f46e5);border-color:transparent;color:var(--dsw-alias-bg-base,#fff)}',
      '.rtk-chip:disabled{opacity:.5;cursor:not-allowed}',
      '.rtk-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:36px;padding:6px 0}',
      '.rtk-row-label{font-size:14px;color:var(--dsw-alias-label-primary,rgba(0,0,0,.9))}',
      '.rtk-row-label small{display:block;font-size:12px;font-weight:400;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.6));margin-top:2px}',
      '.rtk-plugin-card{display:flex;flex-direction:column;gap:12px;padding:8px 0}',
      '.rtk-plugin-head{display:flex;align-items:center;justify-content:space-between;gap:12px}',
      '.rtk-plugin-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary,rgba(0,0,0,.9))}',
      '.rtk-plugin-hint{font-size:12px;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.6));margin:0;line-height:1.5}',
      '.rtk-field{display:flex;flex-direction:column;gap:4px}',
      '.rtk-field label{font-size:12px;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.6))}',
      '.rtk-field input{height:32px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.15));background:var(--dsw-alias-bg-layer-3,#fff);color:var(--dsw-alias-label-primary,rgba(0,0,0,.9));font-size:13px}',
      '.rtk-field input:focus{outline:none;border-color:var(--dsw-alias-brand-primary,#4f46e5)}',
      '.rtk-field input:disabled{opacity:.5}',
    ].join('')
    var CSS_KEY = 'dsh-rtk-plugin/chip.css'
    if (typeof document !== 'undefined'
      && !document.querySelector('style[data-plugin-css=' + JSON.stringify(CSS_KEY) + ']')) {
      var styleTag = document.createElement('style')
      styleTag.dataset.plugin = 'dsh-rtk-plugin'
      styleTag.dataset.pluginCss = CSS_KEY
      styleTag.textContent = CSS
      document.head.appendChild(styleTag)
    }

    // bridge client
    function bridgeDescribe() {
      return fetch(BRIDGE_DESCRIBE, { method: 'POST' }).then(function (res) {
        if (!res.ok) throw new Error('bridge describe failed: ' + res.status)
        return res.json()
      })
    }

    function bridgeMutate(ops, expectedRevision) {
      return fetch(BRIDGE_MUTATE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ops: ops, expectedRevision: expectedRevision })
      }).then(function (res) {
        if (!res.ok) throw new Error('bridge mutate failed: ' + res.status)
        return res.json()
      })
    }

    // hook for settings state
    function useRtkSettings() {
      var enabledState = React.useState(true)
      var enabled = enabledState[0]
      var setEnabled = enabledState[1]
      var guardState = React.useState(true)
      var guardBash = guardState[0]
      var setGuardBash = guardState[1]
      var pathState = React.useState('rtk')
      var rtkPath = pathState[0]
      var setRtkPath = pathState[1]
      var readyState = React.useState(false)
      var ready = readyState[0]
      var setReady = readyState[1]
      var busyState = React.useState(false)
      var busy = busyState[0]
      var setBusy = busyState[1]
      var revState = React.useState(undefined)
      var revision = revState[0]
      var setRevision = revState[1]

      React.useEffect(function () {
        var cancelled = false
        bridgeDescribe().then(function (result) {
          if (cancelled) return
          if (result && result.ok && result.value) {
            if (typeof result.value.enabled === 'boolean') setEnabled(result.value.enabled)
            if (typeof result.value.guardBash === 'boolean') setGuardBash(result.value.guardBash)
            if (typeof result.value.rtkPath === 'string') setRtkPath(result.value.rtkPath)
            if (typeof result.revision === 'number') setRevision(result.revision)
          }
          setReady(true)
        }).catch(function () {
          if (!cancelled) setReady(true)
        })
        return function () { cancelled = true }
      }, [])

      function mutate(ops, nextRevision) {
        if (busy || !ready) return
        setBusy(true)
        bridgeMutate(ops, nextRevision !== undefined ? nextRevision : revision).then(function (result) {
          if (result && result.ok && result.value) {
            if (typeof result.value.enabled === 'boolean') setEnabled(result.value.enabled)
            if (typeof result.value.guardBash === 'boolean') setGuardBash(result.value.guardBash)
            if (typeof result.value.rtkPath === 'string') setRtkPath(result.value.rtkPath)
            if (typeof result.revision === 'number') setRevision(result.revision)
          } else if (result && result.code === 'settings-conflict') {
            // conflict: re-describe
            return bridgeDescribe().then(function (r2) {
              if (r2 && r2.ok && r2.value) {
                if (typeof r2.value.enabled === 'boolean') setEnabled(r2.value.enabled)
                if (typeof r2.value.guardBash === 'boolean') setGuardBash(r2.value.guardBash)
                if (typeof r2.value.rtkPath === 'string') setRtkPath(r2.value.rtkPath)
                if (typeof r2.revision === 'number') setRevision(r2.revision)
              }
            })
          }
          setBusy(false)
        }).catch(function () {
          setBusy(false)
        })
      }

      function toggleEnabled() {
        var previous = enabled
        var next = !enabled
        setEnabled(next)
        bridgeMutate([{ op: 'set', path: ['enabled'], value: next }], revision).then(function (result) {
          if (result && result.ok && result.value && typeof result.value.enabled === 'boolean') {
            setEnabled(result.value.enabled)
            if (typeof result.revision === 'number') setRevision(result.revision)
            if (typeof result.value.guardBash === 'boolean') setGuardBash(result.value.guardBash)
            if (typeof result.value.rtkPath === 'string') setRtkPath(result.value.rtkPath)
          } else if (result && result.code === 'settings-conflict') {
            setEnabled(previous)
            return bridgeDescribe().then(function (r2) {
              if (r2 && r2.ok && r2.value && typeof r2.value.enabled === 'boolean') {
                setEnabled(r2.value.enabled)
                if (typeof r2.revision === 'number') setRevision(r2.revision)
              }
            })
          }
          setBusy(false)
        }).catch(function () {
          setEnabled(previous)
          setBusy(false)
        })
        setBusy(true)
      }

      function toggleGuard() {
        var next = !guardBash
        setGuardBash(next)
        setBusy(true)
        bridgeMutate([{ op: 'set', path: ['guardBash'], value: next }], revision).then(function (result) {
          if (result && result.ok && result.value && typeof result.value.guardBash === 'boolean') {
            setGuardBash(result.value.guardBash)
            if (typeof result.revision === 'number') setRevision(result.revision)
          }
          setBusy(false)
        }).catch(function () {
          setGuardBash(!next)
          setBusy(false)
        })
      }

      function setPath(newPath) {
        setRtkPath(newPath)
      }

      function commitPath() {
        var trimmed = String(rtkPath || '').trim()
        if (trimmed.length === 0) trimmed = 'rtk'
        setBusy(true)
        bridgeMutate([{ op: 'set', path: ['rtkPath'], value: trimmed }], revision).then(function (result) {
          if (result && result.ok && result.value && typeof result.value.rtkPath === 'string') {
            setRtkPath(result.value.rtkPath)
            if (typeof result.revision === 'number') setRevision(result.revision)
          }
          setBusy(false)
        }).catch(function () { setBusy(false) })
      }

      return {
        enabled: enabled,
        guardBash: guardBash,
        rtkPath: rtkPath,
        ready: ready,
        busy: busy,
        revision: revision,
        toggleEnabled: toggleEnabled,
        toggleGuard: toggleGuard,
        setPath: setPath,
        commitPath: commitPath,
        mutate: mutate
      }
    }

    // chip for composer
    function Chip(_props) {
      var s = useRtkSettings()
      var label = s.enabled ? I18N.enabledOn : I18N.enabledOff
      var className = 'rtk-chip' + (s.enabled ? ' rtk-on' : '')
      return React.createElement('button', {
        type: 'button',
        'aria-pressed': s.enabled,
        'aria-label': label,
        title: I18N.hint,
        disabled: s.busy || !s.ready,
        onClick: s.toggleEnabled,
        className: className
      }, label)
    }

    // row for Settings > General
    function GeneralRow(_props) {
      var s = useRtkSettings()
      var enabledLabel = s.enabled ? I18N.on : I18N.off
      var guardLabel = s.guardBash ? I18N.guardOn : I18N.guardOff
      return React.createElement('div', { className: 'rtk-plugin-card' }, [
        React.createElement('div', { className: 'rtk-row', key: 'en', role: 'group', 'aria-label': I18N.label }, [
          React.createElement('span', { className: 'rtk-row-label', key: 'l' },
            I18N.title,
            React.createElement('small', { key: 's' }, I18N.hint)),
          React.createElement('button', {
            key: 't',
            type: 'button',
            'aria-pressed': s.enabled,
            'aria-label': I18N.label + ': ' + enabledLabel,
            title: I18N.hint,
            disabled: s.busy || !s.ready,
            onClick: s.toggleEnabled,
            className: 'rtk-chip' + (s.enabled ? ' rtk-on' : '')
          }, I18N.label + ': ' + enabledLabel)
        ]),
        React.createElement('div', { className: 'rtk-row', key: 'guard', role: 'group', 'aria-label': I18N.guardLabel }, [
          React.createElement('span', { className: 'rtk-row-label', key: 'l' },
            I18N.guardLabel,
            React.createElement('small', { key: 's' }, I18N.guardHint)),
          React.createElement('button', {
            key: 't',
            type: 'button',
            'aria-pressed': s.guardBash,
            'aria-label': I18N.guardLabel + ': ' + guardLabel,
            title: I18N.guardHint,
            disabled: s.busy || !s.ready,
            onClick: s.toggleGuard,
            className: 'rtk-chip' + (s.guardBash ? ' rtk-on' : '')
          }, guardLabel)
        ]),
        React.createElement('div', { className: 'rtk-field', key: 'path' }, [
          React.createElement('label', { key: 'lb', htmlFor: 'rtk-path-gen' }, I18N.pathLabel),
          React.createElement('input', {
            key: 'in',
            id: 'rtk-path-gen',
            type: 'text',
            value: s.rtkPath,
            placeholder: I18N.pathPlaceholder,
            disabled: s.busy || !s.ready,
            onChange: function (e) { s.setPath(e.target.value) },
            onBlur: function () { s.commitPath() },
            onKeyDown: function (e) { if (e.key === 'Enter') { e.currentTarget.blur() } }
          }),
          React.createElement('small', { key: 'hint', style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary,rgba(0,0,0,.5))' } }, I18N.pathHint)
        ])
      ])
    }

    // card for Settings > Plugins
    function PluginCard(_props) {
      var s = useRtkSettings()
      var enabledLabel = s.enabled ? I18N.on : I18N.off
      var guardLabel = s.guardBash ? I18N.guardOn : I18N.guardOff
      return React.createElement('div', { className: 'rtk-plugin-card' }, [
        React.createElement('div', { className: 'rtk-plugin-head', key: 'head' }, [
          React.createElement('span', { className: 'rtk-plugin-title', key: 't' }, I18N.title),
          React.createElement('button', {
            key: 'b',
            type: 'button',
            'aria-pressed': s.enabled,
            'aria-label': I18N.label + ': ' + enabledLabel,
            disabled: s.busy || !s.ready,
            onClick: s.toggleEnabled,
            className: 'rtk-chip' + (s.enabled ? ' rtk-on' : '')
          }, enabledLabel)
        ]),
        React.createElement('p', { className: 'rtk-plugin-hint', key: 'hint' }, I18N.hintPlugin),
        React.createElement('div', { className: 'rtk-row', key: 'guard', role: 'group', 'aria-label': I18N.guardLabel }, [
          React.createElement('span', { className: 'rtk-row-label', key: 'l' }, I18N.guardLabel),
          React.createElement('button', {
            key: 't',
            type: 'button',
            'aria-pressed': s.guardBash,
            'aria-label': I18N.guardLabel + ': ' + guardLabel,
            title: I18N.guardHint,
            disabled: s.busy || !s.ready,
            onClick: s.toggleGuard,
            className: 'rtk-chip' + (s.guardBash ? ' rtk-on' : '')
          }, guardLabel)
        ]),
        React.createElement('small', { key: 'guardHint', style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary,rgba(0,0,0,.5))' } }, I18N.guardHint),
        React.createElement('div', { className: 'rtk-field', key: 'path' }, [
          React.createElement('label', { key: 'lb', htmlFor: 'rtk-path-plugin' }, I18N.pathLabel),
          React.createElement('input', {
            key: 'in',
            id: 'rtk-path-plugin',
            type: 'text',
            value: s.rtkPath,
            placeholder: I18N.pathPlaceholder,
            disabled: s.busy || !s.ready,
            onChange: function (e) { s.setPath(e.target.value) },
            onBlur: function () { s.commitPath() },
            onKeyDown: function (e) { if (e.key === 'Enter') { e.currentTarget.blur() } }
          }),
          React.createElement('small', { key: 'hint', style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary,rgba(0,0,0,.5))' } }, I18N.pathHint)
        ])
      ])
    }

    var inject = ['slots']

    function apply(ctx) {
      // composer chip
      ctx.slots.inject('conversation.input.left', function () {
        return ctx.slots.register({
          name: 'conversation.input.left',
          id: 'rtk-toggle',
          order: 30,
          label: function () { return I18N.label }
        }, Chip)
      })

      // Settings > General row
      ctx.slots.inject('settings.general.item', function () {
        return ctx.slots.register({
          name: 'settings.general.item',
          id: 'rtk-general',
          order: 50,
          label: function () { return I18N.label }
        }, GeneralRow)
      })

      // Settings > Plugins card — use settings.plugin.item (singular) which is the
      // harness's plugin settings slot. Some harness versions expose it as
      // settings.plugins.item plural, so register both to satisfy 1B.
      ctx.slots.inject('settings.plugin.item', function () {
        return ctx.slots.register({
          name: 'settings.plugin.item',
          id: 'rtk-plugin',
          order: 10,
          label: function () { return I18N.title }
        }, PluginCard)
      })

      // fallback plural, if the harness expects it
      try {
        ctx.slots.inject('settings.plugins.item', function () {
          return ctx.slots.register({
            name: 'settings.plugins.item',
            id: 'rtk-plugin-fallback',
            order: 10,
            label: function () { return I18N.title }
          }, PluginCard)
        })
      } catch (e) {
        // slot not available, ignore
      }
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
