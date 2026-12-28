import { useTranslation } from "react-i18next";

import type { MessageSender } from "@spiritagent/api/types";
import { useComposerChipNavigate } from "@spiritagent/ui/composer";

const TITLE_SLOT = "\u0000";

/** Names the user thread that sent a message, and opens it. */
export function MessageSenderLine({
  sender,
}: {
  sender: Extract<MessageSender, { kind: "thread" }>;
}) {
  const { t } = useTranslation();
  const { isNavigable, navigate, threadTitle } = useComposerChipNavigate();
  const target = { kind: "thread" as const, sessionId: sender.threadId };
  const title = threadTitle(sender.threadId) ?? sender.title ?? sender.threadId;
  // Translations place the title at either end of the phrase.
  const [before, after] = t("app.sentFromThread", { title: TITLE_SLOT }).split(TITLE_SLOT);

  return (
    <div className="flex max-w-full whitespace-pre text-[13px] text-muted-foreground">
      <span className="shrink-0">{before}</span>
      {isNavigable(target) ? (
        <button
          type="button"
          className="min-w-0 cursor-pointer truncate rounded-sm text-spirit-blue no-underline underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          onClick={() => navigate(target)}
        >
          {title}
        </button>
      ) : (
        <span className="min-w-0 truncate">{title}</span>
      )}
      <span className="shrink-0">{after}</span>
    </div>
  );
}
