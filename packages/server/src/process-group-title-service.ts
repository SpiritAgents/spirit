import type { JsonValue, ProcessGroupTitleInput, RuntimeEvent } from "@spiritagent/agent-core";
import type { ConversationMessageSnapshot, ToolBlockSnapshot } from "@spiritagent/api/types";
import { toolCallSummaryForPhase } from "@spiritagent/sessions/host/message-ordering";
import {
  buildProcessItems,
  isProcessEligibleMetaMessage,
  processGroupCalls,
} from "@spiritagent/sessions/lib/process-groups";
import type { ProcessGroupTitle } from "@spiritagent/sessions/store/session-store";

type Sample = (
  input: ProcessGroupTitleInput,
  signal: AbortSignal,
) => Promise<string | null | undefined>;
interface TitleHost {
  read(): ProcessGroupTitle[];
  sequence(): number;
  capture(): Sample | undefined;
  publish(title: ProcessGroupTitle): void;
}

interface Revision {
  calls: string[];
  actions: string[];
  final: boolean;
}
interface Group {
  sequence: number;
  latest: Revision;
  dirtySince?: number;
  timer?: NodeJS.Timeout;
  pending?: AbortController;
  ready: boolean;
  sample?: Sample | undefined;
}

const debounceMs = 800;
const maxWaitMs = 5000;

function titleKey(sequence: number, firstCallId: string) {
  return `${sequence}:${firstCallId}`;
}

// Late execute children can precede a wait. A split removes calls from the original group.
function retainsCallsInOrder(previous: string[], calls: string[]) {
  let next = 0;
  for (const id of calls) {
    if (id === previous[next]) next++;
  }
  return next === previous.length;
}

// Use short, model-authored purpose hints. Never duplicate command bodies, file contents,
// reasoning, tool output or attachment data in the instruction.
function actionHint(name: string, request: JsonValue | undefined) {
  if (!request || typeof request !== "object" || Array.isArray(request)) return name;
  const detail =
    typeof request.reason === "string"
      ? request.reason
      : typeof request.path === "string"
        ? request.path.split(/[\\/]/).at(-1)
        : undefined;
  return detail ? name + " " + detail.slice(0, 120) : name;
}

/** A single daemon owns all title requests, independent of the number of attached panes. */
export class ProcessGroupTitleService {
  private rows: ConversationMessageSnapshot[] = [];
  private tools = new Map<string, ToolBlockSnapshot>();
  private confirmedChildren = new Set<string>();
  private turnSequence: number | undefined;
  private groups = new Map<string, Group>();
  private tailAnchor: string | undefined;
  private jobs = new Set<Group>();
  private labels = new Map<string, ProcessGroupTitle>();
  titles: ProcessGroupTitle[] = [];

  constructor(private readonly host: TitleHost) {
    this.reload();
  }

  reload() {
    this.stop();
    this.labels.clear();
    try {
      for (const title of this.host.read()) {
        this.labels.set(titleKey(title.sequence, title.firstCallId), title);
      }
    } catch {
      // Optional presentation metadata must not prevent opening a session.
    }
    this.titles = [...this.labels.values()];
  }

  private cancel(group: Group) {
    clearTimeout(group.timer);
    group.pending?.abort();
    this.jobs.delete(group);
  }

  stop() {
    for (const group of this.jobs) this.cancel(group);
    this.clearRows();
  }

  private clearRows() {
    this.rows = [];
    this.tools.clear();
    this.confirmedChildren.clear();
    this.turnSequence = undefined;
    this.groups.clear();
    this.tailAnchor = undefined;
  }

  finish() {
    if (this.rows.length) this.update(true);
    this.clearRows();
  }

  // The daemon may confirm creation before the parent's queued tool events are drained.
  confirmSubagent(callId: string) {
    const call = this.tools.get(callId);
    if (!call) {
      this.confirmedChildren.add(callId);
    } else if (call.toolName === "tool_call") {
      call.toolName = "subagent";
      this.update(false);
    }
  }

  // Project only the current turn's boundaries and tool identities. This avoids reading the
  // persisted journal during streaming and keeps the same grouping rules as the Web client.
  observe(event: RuntimeEvent<JsonValue>) {
    if (event.kind === "assistant-chunk" || event.kind === "replace-pending-assistant") {
      if (!event.text.trim() || !this.rows.at(-1)?.tool) return;
      this.rows.push({ id: this.rows.length, role: "assistant", content: "body", pending: false });
    } else if (event.kind === "tool-execution-finished") {
      const finished = event.execution;
      const tool = this.tools.get(finished.toolCallId);
      // A detached execute can finish long after its turn, without a parent ID on the result.
      if (!tool) return;
      tool.phase = finished.failed ? "failed" : "succeeded";
      if (finished.hostUi?.mcpApp) tool.mcpApp = finished.hostUi.mcpApp;
      if (!tool.mcpApp) return;
    } else if (event.kind === "tool-call-started" || event.kind === "provider-tool") {
      const { toolCallId, toolName, request } =
        event.kind === "provider-tool"
          ? { toolCallId: event.id, toolName: event.name, request: event.input }
          : event;
      if (!toolCallId || this.tools.has(toolCallId)) return;
      const parentToolCallId = event.kind === "tool-call-started" && event.parentToolCallId;
      let index = this.rows.length;
      if (parentToolCallId) {
        // Match the host timeline's insertion order and skip children from older turns.
        if (!this.tools.has(parentToolCallId)) return;
        while (index > 0) {
          const sibling = this.rows[index - 1]?.tool;
          if (
            sibling?.toolCallId === parentToolCallId ||
            sibling?.parentToolCallId === parentToolCallId
          )
            break;
          index--;
        }
      }
      const artifact =
        toolName === "tool_call" && toolCallSummaryForPhase("running", toolName, request).artifact;
      const tool: ToolBlockSnapshot = {
        toolName:
          toolName === "tool_call" && this.confirmedChildren.delete(toolCallId)
            ? "subagent"
            : toolName,
        toolCallId,
        phase: "running",
        headline: actionHint(toolName, request),
        detailLines: [],
        ...(artifact ? { artifact } : {}),
        ...(parentToolCallId ? { parentToolCallId } : {}),
      };
      this.tools.set(toolCallId, tool);
      this.rows.splice(index, 0, {
        id: this.rows.length,
        role: "assistant",
        pending: false,
        content: "",
        tool,
      });
      this.update(false, index);
      return;
    } else return;
    this.update(false);
  }

  private update(ended: boolean, insertedAt?: number) {
    try {
      // An eligible append can only extend the open group. Late insertions and
      // boundary changes still need the same full grouping as the renderer.
      if (
        this.tailAnchor &&
        insertedAt === this.rows.length - 1 &&
        isProcessEligibleMetaMessage(this.rows[insertedAt])
      ) {
        const [tool] = processGroupCalls(this.rows, [insertedAt]);
        if (!tool) return;
        const group = this.groups.get(this.tailAnchor)!;
        const { calls, actions } = group.latest;
        calls.push(tool.toolCallId!);
        actions.push(tool.headline);
        group.latest = { calls, actions, final: false };
        this.schedule(group);
        return;
      }
      this.sync(ended);
    } catch {
      // Losing the session or a database read must never interrupt a foreground tool.
      this.stop();
    }
  }

  private sync(ended: boolean) {
    const items = buildProcessItems(this.rows, "live");
    this.tailAnchor = undefined;
    const seen = new Set<string>();
    for (const [index, item] of items.entries()) {
      if (item.kind !== "process-group") continue;
      const tools = processGroupCalls(this.rows, item.messageIndices);
      const calls = tools.map((tool) => tool.toolCallId!);
      const anchor = calls[0];
      if (!anchor) continue;
      seen.add(anchor);
      const final = ended || index < items.length - 1;
      if (!final) this.tailAnchor = anchor;
      const existing = this.groups.get(anchor);
      const prev = existing?.latest;
      const extendsPrevious = prev && retainsCallsInOrder(prev.calls, calls);
      if (extendsPrevious && calls.length === prev.calls.length && final === prev.final) continue;
      if (existing && !extendsPrevious) this.cancel(existing);
      const latest = { calls, final, actions: tools.map((tool) => tool.headline) };
      // File edits can advance the rewind cursor between revisions of the same title.
      this.turnSequence ??= this.host.sequence();
      const group: Group =
        existing && extendsPrevious
          ? existing
          : { latest, sequence: this.turnSequence, ready: false };
      group.latest = latest;
      this.groups.set(anchor, group);
      this.schedule(group);
    }
    for (const [id, group] of this.groups) {
      if (!seen.has(id)) {
        this.cancel(group);
        this.groups.delete(id);
      }
    }
  }

  private schedule(group: Group) {
    this.jobs.add(group);
    clearTimeout(group.timer);
    if (group.latest.final) {
      // Pin this group's prefix before a new user turn can replace it.
      group.sample = this.host.capture();
      group.ready = true;
      void this.run(group);
    } else {
      delete group.sample;
      group.ready = false;
      const since = (group.dirtySince ??= Date.now());
      group.timer = setTimeout(
        () => {
          group.ready = true;
          void this.run(group);
        },
        Math.min(debounceMs, Math.max(0, since + maxWaitMs - Date.now())),
      );
      group.timer.unref();
    }
  }

  private async run(group: Group) {
    if (group.pending || !group.ready || !this.jobs.has(group)) return;
    group.ready = false;
    delete group.dirtySince;
    const revision = group.latest;
    // Appends grow the live arrays in place. Keep this sample's prefix stable.
    const firstCallId = revision.calls[0]!;
    const throughCallId = revision.calls.at(-1)!;
    const hints = revision.actions;
    const actions =
      hints.length <= 48 ? hints.slice() : [...hints.slice(0, 16), "...", ...hints.slice(-32)];
    const task = new AbortController();
    group.pending = task;
    const timeout = setTimeout(() => task.abort(), 30000);
    timeout.unref();
    let interrupt!: () => void;
    const interrupted = new Promise<undefined>((resolve) => {
      interrupt = () => resolve(undefined);
    });
    task.signal.addEventListener("abort", interrupt);
    try {
      const sample = revision.final ? group.sample : this.host.capture();
      if (!sample) return;
      const key = titleKey(group.sequence, firstCallId);
      const previous = this.labels.get(key)?.title;
      // Some provider iterators do not observe cancellation while waiting for their next event.
      const title = await Promise.race([
        interrupted,
        sample({ actions, ...(previous ? { previous } : {}), final: revision.final }, task.signal),
      ]);
      if (task.signal.aborted || !title || !this.jobs.has(group)) return;
      const entry = {
        sequence: group.sequence,
        firstCallId,
        throughCallId,
        title,
      };
      this.labels.set(key, entry);
      this.titles = [...this.labels.values()].sort((a, b) => a.sequence - b.sequence);
      this.host.publish(entry);
    } catch {
      // A later change can try again. Never retry a failed optional request in a loop.
    } finally {
      clearTimeout(timeout);
      task.signal.removeEventListener("abort", interrupt);
      delete group.pending;
      if (group.latest === revision) {
        this.jobs.delete(group);
        delete group.sample;
      } else if (group.ready) void this.run(group);
    }
  }
}
