/** The subset of editor-provided MCP transports the daemon can run. */
export type AcpMcpServer = { name: string } & (
  | { type: "http"; url: string; headers: Record<string, string> }
  | { type: "stdio"; command: string; args: string[]; env: Record<string, string> }
);

function invalid(): never {
  throw new Error("Invalid ACP MCP server configuration. Use stdio or HTTP with literal values.");
}

function literal(value: unknown): string {
  if (typeof value !== "string" || value.includes("\0") || value.includes("${env:")) invalid();
  return value;
}

function pairs(value: unknown, http: boolean): Record<string, string> {
  if (!Array.isArray(value)) invalid();
  const seen = new Set<string>();
  return Object.fromEntries(
    value.map((entry: unknown) => {
      if (!entry || typeof entry !== "object" || !("name" in entry) || !("value" in entry))
        invalid();
      const name = literal(entry.name);
      const text = literal(entry.value);
      const key = name.toLowerCase();
      if (!name || name in Object.prototype || seen.has(key)) invalid();
      if (
        http
          ? !/^[!#$%&'*+.^_`|~a-zA-Z0-9-]+$/.test(name) || /[\r\n]/.test(text)
          : !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name)
      )
        invalid();
      seen.add(key);
      return [name, text];
    }),
  );
}

/** Validate the same wire representation before approval and again at the daemon boundary. */
export function parseAcpMcpServers(value: unknown): AcpMcpServer[] {
  if (!Array.isArray(value)) invalid();
  const names = new Set<string>();
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== "object") invalid();
    const input = entry as Record<string, unknown>;
    const name = literal(input.name).trim();
    if (!name || names.has(name) || /\p{Cc}|\p{Cf}/u.test(name)) invalid();
    names.add(name);
    if (input.type === "http") {
      const address = literal(input.url);
      if (!URL.canParse(address)) invalid();
      const url = new URL(address);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) invalid();
      return { name, type: "http", url: url.href, headers: pairs(input.headers, true) };
    }
    if (input.type !== undefined || !Array.isArray(input.args)) invalid();
    const command = literal(input.command).trim();
    if (!command || /\p{Cc}|\p{Cf}/u.test(command)) invalid();
    return {
      name,
      type: "stdio",
      command,
      args: input.args.map(literal),
      env: pairs(input.env, false),
    };
  });
}
