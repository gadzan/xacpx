# Composer quick actions (third-party example)

A UI-only xacpx plugin that contributes chips to the row above the composer.
It is deliberately small: every chip goes through the public
`ui.registerQuickAction` contract, exactly like the built-in
`xacpx.quick-actions-ui` activation.

Install it by copying this directory into `~/.xacpx/plugins/composer-quick-actions/`
and enabling the plugin. Disable it again (Plugin Center toggle or
`/plugins disable composer-quick-actions-example`) and the official chips come
back, including `core:help`, which this plugin takes over while it is enabled.

Files:

- `xacpx-plugin.json` — the manifest. A UI-only plugin still needs a server
  component, so the manifest names `server.mjs`.
- `server.mjs` — the (empty) server component.
- `web.mjs` — the browser module; `activate(ui)` registers two team chips and
  takes over the official `/help` chip.
- `web.d.mts` — type declarations so XACPX's own tests can import `web.mjs`.

The shipped test suite loads this module through the same host path a remote
plugin uses (`PluginUIHost.sync` + `loadModule`), which is what keeps the
example honest about the public contract:

```bash
cd packages/web && bunx vitest run src/__tests__/quick-actions.test.ts
```
