# WeChat Channel

WeChat is an optional xacpx channel plugin. Use it when you want to drive your local or remote agents from WeChat; the local Web workbench remains the default interface.

## Install

```bash
xacpx plugin add @ganglion/xacpx-channel-weixin
```

## Add and pair

```bash
xacpx channel add weixin
xacpx channel login weixin
xacpx restart
```

Scan the QR code printed by `xacpx channel login weixin` to complete pairing.

::: tip No legacy wrapper
The top-level `xacpx login` / `xacpx logout` commands are no longer part of the product surface, and `weacpx-compat` has been removed. Install this plugin directly. To reset pairing without removing the channel:

```bash
xacpx channel logout weixin
xacpx channel login weixin
```
:::

## First session

```text
/ss codex -d /absolute/path/to/your/repo
/help
```

Then send plain text to prompt the current session.

## Manage

```bash
xacpx channel list
xacpx channel show weixin
xacpx channel disable weixin
xacpx channel enable weixin
xacpx channel logout weixin
xacpx channel rm weixin
```

`channel rm weixin` also clears stored credentials. Add `--keep-credentials` only when preservation is intentional.

## Troubleshooting

```bash
xacpx plugin doctor
xacpx channel show weixin
xacpx status
xacpx doctor --smoke --agent codex --workspace backend
```

Check `~/.xacpx/runtime/app.log` for channel errors. If WeChat connects but ignores a sender, review the channel access policy before changing agent configuration.
