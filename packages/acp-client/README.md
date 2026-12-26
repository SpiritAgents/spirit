# @spiritagent/acp-client

Node client for Agent Client Protocol provider extensions. A connection owns one agent process and uses ACP v1 over stdin and stdout. A turn resumes an existing native session when possible, binds the current MCP grants and sends only missing history. Failed prompt submissions are never retried automatically.

Provider extensions supply a command, catalog mapping, login flow and a tool descriptor. The client maps events and asks the host to resolve one-time permission requests. Persistent approvals belong to Spirit. The external agent remains responsible for its native tools, sandbox, and operations that do not request client permission.
