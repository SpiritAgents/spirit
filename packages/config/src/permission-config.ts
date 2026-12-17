export type PermissionRuleAction = "allow" | "ask" | "deny";

/** Each pattern maps to one action. */
export type PermissionDomainRules = Record<string, PermissionRuleAction>;

/** Unknown permission domains are ignored with a lint warning at load time. */
export interface PermissionConfig {
  shell?: PermissionDomainRules;
  read_file?: PermissionDomainRules;
}
