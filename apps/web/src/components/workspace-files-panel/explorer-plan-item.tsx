import { ListTodo } from "lucide-react";
import { useTranslation } from "react-i18next";

import { isElementRtl } from "@/lib/direction";
import { RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { cn } from "@spiritagent/ui/cn";

export type ExplorerPlanItemProps = {
  planPath: string;
  selected: boolean;
  hasOpenHandler: boolean;
  onSelect: () => void;
  onFocusRoot: () => void;
};

export function ExplorerPlanItem({
  planPath,
  selected,
  hasOpenHandler,
  onSelect,
  onFocusRoot,
}: ExplorerPlanItemProps) {
  const { t } = useTranslation();

  return (
    <ul className="list-none space-y-0.5 p-0">
      <li className="min-w-0">
        <RovingFocusItem asChild tabStopId="plan" active={selected}>
          <button
            type="button"
            role="treeitem"
            className={cn(
              "flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-start",
              "text-foreground/90 hover:bg-canvas-hover",
              hasOpenHandler && "cursor-pointer",
              selected && "bg-canvas-hover",
            )}
            style={{ paddingInlineStart: "4px" }}
            aria-current={selected ? "true" : undefined}
            onClick={onSelect}
            onKeyDown={(event) => {
              const collapseKey = isElementRtl(event.currentTarget) ? "ArrowRight" : "ArrowLeft";
              if (event.key === collapseKey) {
                event.preventDefault();
                event.stopPropagation();
                onFocusRoot();
              }
            }}
            title={planPath}
          >
            <span className="inline-block size-3.5 shrink-0" aria-hidden />
            <ListTodo className="size-3.5 shrink-0 opacity-70" aria-hidden strokeWidth={1.75} />
            <span className="min-w-0 truncate">{t("workspace.plan")}</span>
          </button>
        </RovingFocusItem>
      </li>
    </ul>
  );
}
