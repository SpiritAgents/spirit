import type { DesktopExtensionSearchItem } from "@spiritagent/api/types";
import type { SettingsSearchResult } from "@/components/settings/settings-search";
import type { ActionPickerItem } from "@/lib/action-picker";
import type { ExtensionSearchSource } from "@/lib/extension-search";

/** A result of the quick picker, whatever its source. */
export type PickerEntry = {
  value: string;
  label: string;
  disabled?: boolean;
  detail?: string;
  heading?: string;
} & (
  | { kind: "action"; item: ActionPickerItem }
  | { kind: "file"; path: string; absolute: boolean }
  | ({ kind: "setting" } & SettingsSearchResult)
  | { kind: "thread"; sessionId: string; workspace: string | null }
  | { kind: "extension"; contributor: ExtensionSearchSource; item: DesktopExtensionSearchItem }
  | { kind: "authorization"; contributor: ExtensionSearchSource }
);

export type PickerSection = { label?: string; entries: PickerEntry[] };

/** The first entry carries the heading, so a heading never becomes a keyboard stop. */
export function flattenPickerSections(sections: readonly PickerSection[]): PickerEntry[] {
  return sections.flatMap(({ label, entries }) =>
    entries.map((entry, index) => (index || !label ? entry : { ...entry, heading: label })),
  );
}

export function sortPickerSections<T extends { label?: string }>(
  sections: readonly T[],
  language: string,
): T[] {
  // Chinese labels sort by pinyin. Languages without that collation keep their own order.
  const { compare } = new Intl.Collator(language, { collation: "pinyin" });
  return sections.toSorted((left, right) => compare(left.label ?? "", right.label ?? ""));
}
