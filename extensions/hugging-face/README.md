# Hugging Face for Spirit

A built-in Spirit extension for exploring models, datasets, Spaces, papers, and
documentation on the Hugging Face Hub.

## Tools

The extension connects to `https://huggingface.co/mcp?bouquet=ptc` over Streamable
HTTP. The [PTC toolset](https://github.com/huggingface/hf-mcp-server/blob/main/docs/ptc.md)
exposes individual Hub operations with structured results. Spirit discovers the
tools and runs the orchestration code in its own Code Mode runtime. This preset
ignores saved tool selections and connected Gradio Spaces.

## Authorization

Public tools work without signing in. Connecting an account requests all scopes
advertised by the [MCP resource](https://huggingface.co/.well-known/oauth-protected-resource):
`openid profile read-mcp read-repos contribute-repos write-repos jobs`.
The grant can allow access to private repositories, repository creation and
writes, and paid compute jobs. Hub permissions still apply to each operation.

Spirit uses its [client metadata](https://spirit.dev/oauth/client-metadata.json),
authorization code with PKCE S256, and a loopback callback on an ephemeral port.
The extension stores tokens in the `oauthCredentials` secret slot and refreshes
them in the background. Disconnecting clears local credentials and restores
anonymous access. It does not revoke the grant on Hugging Face.

The separate Hugging Face provider manages its own inference credentials.

## License

MIT — see [LICENSE](LICENSE). The Hugging Face logo identifies the integration and is used
unmodified from Hugging Face's official brand assets at https://huggingface.co/brand;
**Spirit** is the extension author, not the owner of Hugging Face.

Hugging Face, the Hugging Face logo, and related marks are trademarks or registered trademarks
of Hugging Face, Inc. or its affiliates.
