export type KeyModifier = "Alt" | "Control" | "Meta" | "Shift";

export interface KeyDefinition {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
}

export interface KeyChord {
  modifiers: KeyModifier[];
  key: KeyDefinition;
}

const MODIFIER_ALIASES: Record<string, KeyModifier> = {
  alt: "Alt",
  option: "Alt",
  control: "Control",
  ctrl: "Control",
  meta: "Meta",
  cmd: "Meta",
  command: "Meta",
  shift: "Shift",
};

const NAMED_KEYS: Record<string, KeyDefinition> = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  Insert: { key: "Insert", code: "Insert", keyCode: 45 },
};
for (let index = 1; index <= 12; index += 1) {
  NAMED_KEYS[`F${index}`] = { key: `F${index}`, code: `F${index}`, keyCode: 111 + index };
}
const NAMED_KEY_ALIASES: Record<string, string> = {
  return: "Enter",
  esc: "Escape",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  del: "Delete",
  " ": "Space",
};

const PUNCTUATION_CODES: Record<string, [code: string, keyCode: number]> = {
  "-": ["Minus", 189],
  "=": ["Equal", 187],
  "[": ["BracketLeft", 219],
  "]": ["BracketRight", 221],
  "\\": ["Backslash", 220],
  ";": ["Semicolon", 186],
  "'": ["Quote", 222],
  ",": ["Comma", 188],
  ".": ["Period", 190],
  "/": ["Slash", 191],
  "`": ["Backquote", 192],
};

/** Clipboard and native-menu shortcuts reach the host, not the page, so they are refused. */
const REFUSED_CHORDS = new Set(["c", "v", "x", "q", "w", "n", "t", "r", "m", "h", ","]);

function characterKeyDefinition(char: string): KeyDefinition {
  if (/^[a-z]$/iu.test(char)) {
    const upper = char.toUpperCase();
    return { key: char, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: char };
  }
  if (/^[0-9]$/u.test(char)) {
    return { key: char, code: `Digit${char}`, keyCode: char.charCodeAt(0), text: char };
  }
  const punctuation = PUNCTUATION_CODES[char];
  if (punctuation) {
    return { key: char, code: punctuation[0], keyCode: punctuation[1], text: char };
  }
  return { key: char, code: "", keyCode: 0, text: char };
}

function resolveKey(name: string): KeyDefinition | undefined {
  const named = NAMED_KEYS[name] ?? NAMED_KEYS[NAMED_KEY_ALIASES[name.toLowerCase()] ?? ""];
  if (named) return named;
  const caseInsensitive = Object.keys(NAMED_KEYS).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  if (caseInsensitive) return NAMED_KEYS[caseInsensitive];
  return [...name].length === 1 ? characterKeyDefinition(name) : undefined;
}

/** Parses "Enter", "Control+A", or "Meta+Shift+K" into modifiers and the final key. */
export function parseKeyChord(input: string): KeyChord {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("key must not be empty.");
  const parts = trimmed === "+" ? ["+"] : trimmed.split("+").filter((part) => part.length > 0);
  const keyName = parts.pop();
  const modifiers: KeyModifier[] = [];
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part.toLowerCase()];
    if (!modifier) throw new Error(`Unknown modifier "${part}" in key "${input}".`);
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  let key = keyName ? resolveKey(keyName) : undefined;
  if (!key) throw new Error(`Unknown key "${keyName ?? input}".`);
  // Chords report the unshifted letter, as a keyboard does: Meta+K is key "k", Meta+Shift+K is "K".
  if (modifiers.length > 0 && /^[a-z]$/iu.test(key.key)) {
    const letter = modifiers.includes("Shift") ? key.key.toUpperCase() : key.key.toLowerCase();
    key = { ...key, key: letter, text: letter };
  }
  if (
    (modifiers.includes("Control") || modifiers.includes("Meta")) &&
    REFUSED_CHORDS.has(key.key.toLowerCase())
  ) {
    throw new Error(
      `"${input}" is a clipboard or app shortcut and is refused. Use fill or type for text, and evaluate to read page text.`,
    );
  }
  return { modifiers, key };
}
