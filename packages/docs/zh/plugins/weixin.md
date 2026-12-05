# 微信通道

微信是 xacpx 的可选通道插件。当你希望从微信驱动本机或远端 Agent 时安装它；本地 Web 工作台仍然是默认界面。

## 安装

```bash
xacpx plugin add @ganglion/xacpx-channel-weixin
```

## 添加并配对

```bash
xacpx channel add weixin
xacpx channel login weixin
xacpx restart
```

使用微信扫描 `xacpx channel login weixin` 输出的二维码完成配对。

::: tip 不再需要旧包装层
顶层 `xacpx login` / `xacpx logout` 已不属于产品接口，`weacpx-compat` 也已移除。请直接安装本插件。若要在不删除频道的情况下重置配对：

```bash
xacpx channel logout weixin
xacpx channel login weixin
```
:::

## 第一个 Thread

```text
/thread new session my-project
/help
```

之后直接发送普通文本即可向绑定的 Thread 提问。

## 管理

```bash
xacpx channel list
xacpx channel show weixin
xacpx channel disable weixin
xacpx channel enable weixin
xacpx channel logout weixin
xacpx channel rm weixin
```

`channel rm weixin` 会同时清除已存凭据。只有确实需要保留时才加 `--keep-credentials`。

## 排错

```bash
xacpx plugin doctor
xacpx channel show weixin
xacpx status
xacpx doctor --smoke --agent codex --workspace backend
```

通道错误请检查 `~/.xacpx/runtime/app.log`。如果微信已连接但忽略发送者，请先检查通道访问策略，再调整 Agent 配置。
