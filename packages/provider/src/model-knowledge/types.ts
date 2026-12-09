/** A loaded record with its compiled, start-anchored regex; record order is match priority. */
export interface CompiledModelKnowledgeRecord {
  match: string;
  regex: RegExp;
  declare: Record<string, unknown>;
}

export interface CompiledModelKnowledgeSource {
  readonly records: readonly CompiledModelKnowledgeRecord[];
  readonly defaults?: CompiledModelKnowledgeRecord;
}
