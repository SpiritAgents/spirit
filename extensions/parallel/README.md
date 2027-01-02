# Parallel for Spirit

Parallel is an opt-in built-in extension. It connects to the HTTP MCP server at
`https://mcp.parallel.ai/mcp`. Search and fetch are available without signing in.
Authorizing Parallel adds a Bearer token to MCP requests. Disconnecting restores
keyless access.

## Architecture

- [spirit-extension.json](spirit-extension.json) declares one MCP server, an OAuth
  action and its authorization view. The Daemon runs the backend. The page uses
  the Spirit extension SDK for the view bridge, locale changes and text direction.
- [mcp.json](mcp.json) uses the optional header template
  `Bearer ${extension-secret?:oauthCredentials:accessToken}`. The host omits the
  header when the slot or access token is absent.
- The extension's `src/oauth-config.ts` configures the shared
  `@spiritagent/oauth` runtime. Spirit's client ID is the metadata document
  published by `apps/site` at `https://spirit.dev/oauth/client-metadata.json`.
  Authorization uses PKCE S256, scope `*` and the resource indicator
  `https://mcp.parallel.ai/mcp?login`. The `?login` query belongs only to the
  OAuth resource.
- The callback listens on an ephemeral port at `http://127.0.0.1/callback`.
  Requests with unrelated state leave the listener open. A matching response must
  carry exactly one `iss` equal to `https://platform.parallel.ai/getServiceKeys`.
  Cancellation, disposal and a ten-minute timeout release the listener.
- The runtime stores tokens, `accessTokenExpiresAt` and `refreshLeadMs` together in
  the `oauthCredentials` secret. A ten-minute token refreshes after eight minutes.
  Refresh runs under the secret lock to serialize rotating grants. The runtime
  retains the current refresh token if the response omits a replacement.
- HTTP 401 or HTTP 400 with `invalid_grant` retires the credential. On transient
  failure, the scheduler retries by expiry, then removes the expired access token
  if refresh still fails. MCP can continue keyless while the runtime retries with
  the retained refresh token. The authorization view still offers Disconnect.
- Disconnect removes the local secret before posting a form containing only
  `refresh_token` to `https://platform.parallel.ai/getServiceKeys/token/revoke`.
  A failed revocation is logged and leaves the extension disconnected.

## Build and Test

Run these commands from the repository root with workspace dependencies built.

```sh
pnpm --filter @spiritagent/parallel build
pnpm --filter @spiritagent/parallel test
```

The connector build emits `dist/extension`. The `@spiritagent/extensions` build
assembles it alongside the shared OAuth runtime in `extensions/.shared` and
generates the built-in marketplace. The registry tests load the installed backend
and exercise MCP tool discovery against a loopback server. The OAuth tests use
a simulated token endpoint and a real loopback callback. No account is required.

## License

MIT — see [LICENSE](LICENSE). Spirit authors this extension. The icon is a
temporary text placeholder.
