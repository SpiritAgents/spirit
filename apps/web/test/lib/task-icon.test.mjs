import { expect, test } from "vitest";

import { resolveTaskIcon } from "@/lib/task-icon";

test("resolveTaskIcon resolves Spirit icons, curated Lucide icons, aliases, and returns none for unknown ids", () => {
  const spirit = resolveTaskIcon("compose");
  expect(spirit.kind).toBe("spirit");
  expect(resolveTaskIcon("folder-open")).toEqual(resolveTaskIcon("folder-expanded"));

  const lucide = resolveTaskIcon("terminal");
  expect(lucide.kind).toBe("lucide");
  if (lucide.kind === "lucide") {
    expect(lucide.name).toBe("terminal");
    expect(lucide.component).toBeTruthy();
  }

  const camel = resolveTaskIcon("FlaskConical");
  expect(camel.kind).toBe("lucide");
  if (camel.kind === "lucide") {
    expect(camel.name).toBe("flask-conical");
  }

  const alias = resolveTaskIcon("alert-triangle");
  expect(alias.kind).toBe("lucide");

  expect(resolveTaskIcon("nonexistent-icon-xyz")).toEqual({ kind: "none" });
  expect(resolveTaskIcon("constructor")).toEqual({ kind: "none" });
  expect(resolveTaskIcon("toString")).toEqual({ kind: "none" });
  expect(resolveTaskIcon("__proto__")).toEqual({ kind: "none" });
  expect(resolveTaskIcon(undefined)).toEqual({ kind: "none" });
});
