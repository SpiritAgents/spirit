export function resolveEffectiveEmptySession(input: {
  sessionMessageCount: number;
  subagentViewActive: boolean;
  compactionDemoActive: boolean;
  longConversationListDemoActive: boolean;
  approvalPreviewDemoActive: boolean;
  toolCardPreviewDemoActive: boolean;
}): boolean {
  if (
    input.compactionDemoActive ||
    input.longConversationListDemoActive ||
    input.approvalPreviewDemoActive ||
    input.toolCardPreviewDemoActive ||
    input.subagentViewActive
  ) {
    return false;
  }
  return input.sessionMessageCount === 0;
}
