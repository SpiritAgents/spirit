import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Ellipsis } from "@spiritagent/icons/ellipsis";
import { ArrowUp, Send, Trash2 } from "lucide-react";

import { Button } from "@spiritagent/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@spiritagent/ui/dropdown-menu";
import { DESKTOP_INSTANT_HOVER_OVERLAY } from "@/lib/desktop-chrome";
import { cn } from "@spiritagent/ui/cn";

type QueuedUserMessageActionsProps = {
  queueId: string;
  canMoveUp: boolean;
  busy?: boolean;
  onMoveUp(queueId: string): void | Promise<void>;
  onSendNow(queueId: string): void | Promise<void>;
  onDelete(queueId: string): void | Promise<void>;
  children: ReactNode;
};

export function QueuedUserMessageActions({
  queueId,
  canMoveUp,
  busy = false,
  onMoveUp,
  onSendNow,
  onDelete,
  children,
}: QueuedUserMessageActionsProps) {
  const { t } = useTranslation();

  return (
    <div className="group/queued-message inline-flex max-w-full items-center gap-1.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("queue.actionsAria")}
            title={t("queue.actionsAria")}
            className={cn(
              "shrink-0 text-muted-foreground hover:!text-foreground focus-visible:!text-foreground",
              DESKTOP_INSTANT_HOVER_OVERLAY,
              "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/queued-message:opacity-100 [@media(hover:hover)]:group-focus-within/queued-message:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:aria-expanded:opacity-100",
            )}
          >
            <Ellipsis className="size-4" aria-hidden strokeWidth={1.75} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="bottom"
          align="end"
          sideOffset={4}
          className="w-44"
          aria-label={t("queue.actionsAria")}
        >
          <DropdownMenuItem
            disabled={busy || !canMoveUp}
            onSelect={() => {
              void onMoveUp(queueId);
            }}
          >
            <ArrowUp className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
            <span className="min-w-0 flex-1 truncate">{t("queue.moveUp")}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={busy}
            onSelect={() => {
              void onSendNow(queueId);
            }}
          >
            <Send className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
            <span className="min-w-0 flex-1 truncate">{t("queue.sendNow")}</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={busy}
            onSelect={() => {
              void onDelete(queueId);
            }}
          >
            <Trash2 className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
            <span className="min-w-0 flex-1 truncate">{t("queue.delete")}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
