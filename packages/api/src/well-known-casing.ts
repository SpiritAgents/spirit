/**
 * Canonical casing for well-known tokens that naive title-casing gets wrong
 * (`gpt` → `GPT`, not `Gpt`). Keys are lowercase tokens — or token sequences
 * joined by a single space for forms that tokenization would otherwise split
 * (`z ai`). Matching is whole-token and case-insensitive, so `gpt4o` is not
 * affected.
 */
export const WELL_KNOWN_CASING_OVERRIDES: Readonly<Record<string, string>> = {
  ai: "AI",
  aws: "AWS",
  bytedance: "ByteDance",
  cli: "CLI",
  deepseek: "DeepSeek",
  devops: "DevOps",
  github: "GitHub",
  glm: "GLM",
  gpt: "GPT",
  mcp: "MCP",
  mimo: "MiMo",
  minimax: "MiniMax",
  nvidia: "NVIDIA",
  oauth: "OAuth",
  openai: "OpenAI",
  oss: "OSS",
  spacexsi: "SpaceXSI",
  stepfun: "StepFun",
  tui: "TUI",
  huggingface: "Hugging Face",
  moonshotai: "Moonshot AI",
  zai: "Z.ai",
  "z ai": "Z.ai",
};
