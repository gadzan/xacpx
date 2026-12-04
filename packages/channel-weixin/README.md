# @ganglion/xacpx-channel-weixin

The optional WeChat channel plugin for xacpx.

xacpx is a local-first AI coding workbench. WeChat is one equal plugin alongside Feishu, Discord, and Yuanbao — it is not built into the core, and you only need it if you want to drive agents from WeChat.

## Install

```bash
xacpx plugin add @ganglion/xacpx-channel-weixin
```

## Add and pair the channel

```bash
xacpx channel add weixin
xacpx channel login weixin
xacpx restart
```

`xacpx channel login weixin` prints a QR code. Scan it with WeChat to complete pairing.

The top-level `xacpx login` / `xacpx logout` commands are no longer part of the product surface. The legacy `weacpx-compat` package has been removed. To reset pairing without removing the channel:

```bash
xacpx channel logout weixin
xacpx channel login weixin
```

## Start a session

After the plugin is running, send:

```text
/ss codex -d /absolute/path/to/your/repo
/help
```

Then send plain text to prompt the current session.

## Manage the channel

```bash
xacpx channel list
xacpx channel show weixin
xacpx channel disable weixin
xacpx channel enable weixin
xacpx channel logout weixin
xacpx channel rm weixin
```

Removing the channel also clears its stored login credentials. Use `--keep-credentials` only when you intentionally want to preserve them.

## Troubleshooting

```bash
xacpx plugin doctor
xacpx channel show weixin
xacpx status
```

- **Plugin not found:** run `xacpx plugin known` and confirm the package name.
- **QR login does not appear:** make sure the daemon is running and the `weixin` channel is enabled.
- **Bot ignores messages:** check the channel access policy and `~/.xacpx/runtime/app.log`.
- **Agent does not reply:** run `xacpx doctor --smoke --agent codex --workspace backend` on the host.

## Security

The plugin stores WeChat credentials locally under the xacpx home directory. Do not paste login state, tokens, or QR session data into issues or chat. If a machine is lost or a credential is exposed, remove the channel and pair again.
