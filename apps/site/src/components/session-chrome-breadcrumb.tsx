import { SessionChromeBreadcrumb as SharedSessionChromeBreadcrumb } from "@spiritagent/ui/chrome/session-chrome-breadcrumb";

type SessionChromeBreadcrumbProps = {
  sessionTitle: string;
  subagentPromptText?: string | null;
  onExitSubagentViewer?: () => void;
};

export function SessionChromeBreadcrumb({
  sessionTitle,
  subagentPromptText,
  onExitSubagentViewer,
}: SessionChromeBreadcrumbProps) {
  return (
    <SharedSessionChromeBreadcrumb
      sessionTitle={sessionTitle}
      subagentPromptText={subagentPromptText}
      onExitSubagentViewer={onExitSubagentViewer}
      showNativeTitle
      navigationLandmark={false}
    />
  );
}
