# @ganglion/xacpx-channel-web

The local Web workbench for one xacpx daemon. It serves the shared dashboard on this machine and talks to the daemon directly, so a Relay Hub is not required.

This package ships as a dependency of `@ganglion/xacpx`. A normal install needs only:

```bash
npm i -g @ganglion/xacpx
xacpx start
```

With `channels: []`, xacpx injects the Web workbench in memory for `start` / `run`; `start` / `run` / `status` print the effective address. The default is `http://127.0.0.1:7138`, and nothing is persisted.

## Customize or disable

Use `XACPX_DEFAULT_WEB_PORT=<port>` for a one-process port override, or `XACPX_NO_DEFAULT_WEB=1` to disable automatic injection:

```bash
XACPX_DEFAULT_WEB_PORT=8080 xacpx start
XACPX_NO_DEFAULT_WEB=1 xacpx start
```

Persist an explicit `web` channel when you want a fixed address or the local terminal (choose the command that fits):

```bash
xacpx channel add web --port 8080 --host 127.0.0.1
xacpx channel add web --host 192.168.1.20 --token <secret>
xacpx channel add web --no-terminal
xacpx restart
```

An explicit `web` channel always wins over the automatic default. A non-loopback address is refused unless `--token` is set, and it must be the address the browser opens, not `0.0.0.0`. To disable Web persistently:

```json
{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }
```

The explicit channel enables the local terminal by default; `--no-terminal` turns it off. It reuses the Relay channel's terminal module, not a Relay connection. Running a Relay dashboard at the same time keeps a second terminal process. A permission card is attached to the chat key until core includes the session. Remote desktop viewing is not part of this version.
