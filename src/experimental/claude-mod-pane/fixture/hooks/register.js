let count = 0

export function register(on) {
  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    if (e.surface === 'desktop') {
      await $.ui.open({ id: 'pane-probe', title: 'Pane Probe', rows: 12 })
    }
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    return Box({
      flexDirection: 'row',
      gap: 1,
      children: [
        Text({ key: 'above-status', children: `Pane Mod fixture · count=${count}` }),
        Button({
          key: 'above-inc',
          label: '+1',
          onPress: () => {
            count += 1
            $.ui.invalidate('ui.render')
          },
        }),
      ],
    })
  })

  on('ui.render', { component: 'Pane' }, ($, e, next) => {
    if (e.requestId !== 'pane-probe') return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    return Box({
      flexDirection: 'column',
      gap: 1,
      padding: 1,
      children: [
        Text({ key: 'pane-title', children: 'Pane Probe' }),
        Text({ key: 'pane-count', children: `Count: ${count}` }),
        Button({
          key: 'pane-inc',
          label: 'Increment',
          variant: 'primary',
          onPress: () => {
            count += 1
            $.ui.invalidate('ui.render')
          },
        }),
      ],
    })
  })
}
