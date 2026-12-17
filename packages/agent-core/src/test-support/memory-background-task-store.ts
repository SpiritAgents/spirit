import type {
  BackgroundTaskCreateInput,
  BackgroundTaskRecord,
  BackgroundTaskStore,
} from "../background-tasks.js";

export class MemoryBackgroundTaskStore implements BackgroundTaskStore {
  readonly records = new Map<string, BackgroundTaskRecord>();
  readonly outputs = new Map<string, string>();
  private seq = 1;

  async create(input: BackgroundTaskCreateInput): Promise<BackgroundTaskRecord> {
    const id = `task_${String(this.seq++).padStart(12, "0")}`;
    const now = Date.now();
    const record: BackgroundTaskRecord = {
      version: 1,
      id,
      ...input,
      owner: { id: "owner_test", pid: process.pid },
      status: "starting",
      background: false,
      outputPath: `/tasks/${input.kind}-${id}.log`,
      startedAtUnixMs: now,
      updatedAtUnixMs: now,
      elapsedMs: 0,
    };
    this.records.set(id, structuredClone(record));
    this.outputs.set(id, "");
    return structuredClone(record);
  }

  async save(record: BackgroundTaskRecord): Promise<void> {
    this.records.set(record.id, structuredClone(record));
  }

  async appendOutput(taskId: string, text: string): Promise<void> {
    this.outputs.set(taskId, (this.outputs.get(taskId) ?? "") + text);
  }

  async readOutputTail(taskId: string, maxChars: number): Promise<string> {
    return (this.outputs.get(taskId) ?? "").slice(-maxChars);
  }

  async list(): Promise<BackgroundTaskRecord[]> {
    return [...this.records.values()].map((record) => structuredClone(record));
  }
}
