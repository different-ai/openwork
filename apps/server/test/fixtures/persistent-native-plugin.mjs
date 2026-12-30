import { registerPersistent } from "@openwork/agent-rules/plugins/persistent"

export default {
  id: "openwork.native-responses-probe",
  async setup(ctx) {
    const { route, authorizationURL } = ctx.options
    const provider = await ctx.provider.transform(editor => editor.update(route.providerID, item => {
      item.integrationID = "fixture-key"
      item.activation = "enabled"
    }))
    const cleanup = await registerPersistent(ctx, {
      routes: [route], rest: true,
      async authorize(selected, signal, sessionID) {
        const result = await fetch(authorizationURL, {
          method: "POST", signal, body: JSON.stringify({ sessionID, pin: selected.pin }),
        })
        return result.ok
      },
    })
    return async () => {
      await cleanup()
      await provider.dispose()
    }
  },
}
