export type DesktopNotificationKind =
  | "task-complete"
  | "approval"
  | "ask-questions"
  | "generic"
  | "extension";

export type DesktopNotificationAction =
  | {
      type: "button";
      text: string;
      action?: "allow" | "deny" | "focus";
    }
  | {
      type: "text";
      text: string;
      placeholder?: string;
      action: "reply";
    };

export type DesktopNotificationContext = {
  requestId?: string;
  approvalId?: string;
  questionToolCallId?: string;
  questionId?: string;
  page?: { extensionId: string; contributionId: string; route?: string };
  sessionId?: string;
};
