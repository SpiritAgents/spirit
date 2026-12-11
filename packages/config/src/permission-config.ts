/** Action a single permission rule applies when its pattern matches. */
export type PermissionRuleAction = "allow" | "ask" | "deny";

/** Rules of one permission domain: pattern (map key) -> action. */
export type PermissionDomainRules = Record<string, PermissionRuleAction>;

/**
 * Three-state permission allowlist stored in `config.json` under `permission`.
 * Domains may grow later (edit, web_fetch, MCP, ...); unknown domains are
 * ignored with a lint warning at load time.
 */
export interface PermissionConfig {
  shell?: PermissionDomainRules;
  read_file?: PermissionDomainRules;
}
