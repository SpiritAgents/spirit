import type { ReactNode } from "react";

import type { SpiritChipPayload } from "../lexical/spirit-chip-payload.js";
import {
  ElementChip,
  FileSnippetChip,
  GitCommitChip,
  MessageQuoteChip,
  PrDiffChip,
  TerminalSnippetChip,
} from "./attachment-chips.js";
import { SkillChip } from "./skill-chip.js";
import { WorkspaceFileChip } from "./workspace-file-chip.js";
import { SessionReferenceChip } from "./session-reference-chip.js";

export function SpiritChipDecorator({ payload }: { payload: SpiritChipPayload }): ReactNode {
  switch (payload.kind) {
    case "skill":
      return <SkillChip alias={payload.alias} />;
    case "workspaceFile":
      return <WorkspaceFileChip path={payload.path} sourceTabId={payload.sourceTabId} />;
    case "sessionReference":
      return <SessionReferenceChip path={payload.path} title={payload.title} />;
    case "element":
      return <ElementChip attachment={payload.attachment} />;
    case "prDiff":
      return <PrDiffChip attachment={payload.attachment} />;
    case "gitCommit":
      return <GitCommitChip attachment={payload.attachment} />;
    case "terminalSnippet":
      return <TerminalSnippetChip attachment={payload.attachment} />;
    case "fileSnippet":
      return <FileSnippetChip attachment={payload.attachment} />;
    case "messageQuote":
      return <MessageQuoteChip attachment={payload.attachment} />;
    default: {
      const _exhaustive: never = payload;
      return _exhaustive;
    }
  }
}
