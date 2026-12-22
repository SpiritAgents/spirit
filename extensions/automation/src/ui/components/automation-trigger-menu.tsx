import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Clock } from "@spiritagent/icons/clock";
import { TEXT_LINK_POPOVER_CLASS } from "@spiritagent/ui/link";

import { ExtensionIcon } from "@spiritagent/ui/chrome/extension-icon";
import { useDirection } from "@spiritagent/ui/direction";
import { needsCjkSpaceBetween } from "@spiritagent/ui/cjk";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@spiritagent/ui/dropdown-menu";
import { Input } from "@spiritagent/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import {
  DESKTOP_GHOST_MENU_TRIGGER,
  DESKTOP_OVERLAY_LIST_CONTENT,
  DESKTOP_OVERLAY_LIST_FILTER_HEADER,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST,
  DESKTOP_OVERLAY_LIST_LIST_PADDING,
  DESKTOP_OVERLAY_LIST_SCROLL_AREA,
  DESKTOP_OVERLAY_LIST_SHELL,
  DESKTOP_OVERLAY_SHORT_LIST_PADDING,
  DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH,
  DESKTOP_OVERLAY_LIST_SUB_TRIGGER,
  stopOverlayScrollPropagation,
} from "@spiritagent/ui/chrome";
import { formatTriggerLabel } from "@spiritagent/automations/triggers";
import { buildAutomationTriggerFormatLabels } from "../lib/automation-trigger-i18n.js";
import type {
  AutomationTimeSchedule,
  AutomationTrigger,
  AutomationTriggerMenuItem,
  AutomationTriggerMenuPage as TriggerMenuPage,
} from "@spiritagent/extension-sdk/automation";
import type {
  ContributedTrigger,
  ResolveTriggerMenuRequest,
  CancelTriggerMenuRequest,
  ValidateTriggerRequest,
} from "../../page-contract.js";
import { AutomationTimeScheduleOptions } from "./automation-schedule-menu.js";
import { DESKTOP_MENU_TRIGGER_TEXT_CLASS } from "@spiritagent/ui/chrome/chrome-tokens";
import { cn } from "@spiritagent/ui/cn";

export const DEFAULT_TIME_TRIGGER = {
  kind: "time",
  schedule: { kind: "daily", hour: 20, minute: 0 },
} as const;

export type AutomationTriggerRuntime = {
  contributions: ContributedTrigger[];
  resolveMenu(request: ResolveTriggerMenuRequest): Promise<TriggerMenuPage>;
  cancelMenu(request: CancelTriggerMenuRequest): Promise<void>;
  validate(request: ValidateTriggerRequest): Promise<AutomationTrigger>;
  openExtensionDetails(extensionId: string): void;
};

type AutomationTriggerMenuProps = {
  trigger: AutomationTrigger;
  disabled?: boolean;
  onValidatingChange?(pending: boolean): void;
  onTriggerChange(trigger: AutomationTrigger): void;
  runtime: AutomationTriggerRuntime;
};

export function AutomationTriggerMenu({
  trigger,
  disabled,
  onValidatingChange,
  onTriggerChange,
  runtime,
}: AutomationTriggerMenuProps) {
  const { t } = useTranslation();

  const [validationError, setValidationError] = useState<string>();
  const pending = useRef(false);
  const validate = async (request: ValidateTriggerRequest) => {
    if (pending.current) return;
    pending.current = true;
    onValidatingChange?.(true);
    setValidationError(undefined);
    try {
      onTriggerChange(await runtime.validate(request));
    } catch (error) {
      setValidationError(error instanceof Error ? error.message : String(error));
    } finally {
      pending.current = false;
      onValidatingChange?.(false);
    }
  };
  const label = formatTriggerLabel(trigger, buildAutomationTriggerFormatLabels(t));
  const timeSchedule: AutomationTimeSchedule =
    trigger.kind === "time" ? trigger.schedule : DEFAULT_TIME_TRIGGER.schedule;

  const setTimeSchedule = (schedule: AutomationTimeSchedule) => {
    setValidationError(undefined);
    onTriggerChange({ kind: "time", schedule });
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            className={cn(
              DESKTOP_GHOST_MENU_TRIGGER,
              "text-muted-foreground",
              DESKTOP_MENU_TRIGGER_TEXT_CLASS,
            )}
          >
            <span className="min-w-0 truncate">{label}</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className={cn(DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH, "z-[120] p-0")}
        >
          <div className={DESKTOP_OVERLAY_SHORT_LIST_PADDING}>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={disabled} className="gap-2">
                <Clock className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                {t("automations.trigger.time")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                className={cn(DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH, "z-[130] p-0")}
              >
                <div className={DESKTOP_OVERLAY_SHORT_LIST_PADDING}>
                  <AutomationTimeScheduleOptions
                    schedule={timeSchedule}
                    disabled={disabled}
                    onScheduleChange={setTimeSchedule}
                  />
                </div>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            {runtime.contributions.map((contribution) => (
              <ContributedTriggerItem
                key={contribution.kind}
                contribution={contribution}
                disabled={disabled}
                onSelect={validate}
                runtime={runtime}
              />
            ))}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      {validationError ? (
        <span role="alert" className="basis-full text-xs text-destructive">
          {validationError}
        </span>
      ) : null}
    </>
  );
}

const AUTHORIZE_TAG_PATTERN = /^([\s\S]*?)<authorize>([\s\S]*?)<\/authorize>([\s\S]*)$/u;

function renderAuthorizationRequiredHint(message: string, onAuthorize: () => void): ReactNode {
  const match = AUTHORIZE_TAG_PATTERN.exec(message);
  if (!match) {
    return message;
  }
  const [, before = "", linkText = "", after = ""] = match;
  return (
    <>
      {before}
      {needsCjkSpaceBetween(before, linkText) ? " " : null}
      <button type="button" className={TEXT_LINK_POPOVER_CLASS} onClick={onAuthorize}>
        {linkText}
      </button>
      {needsCjkSpaceBetween(linkText, after) ? " " : null}
      {after}
    </>
  );
}

function ContributedTriggerItem({
  contribution,
  disabled,
  onSelect,
  runtime,
}: {
  contribution: ContributedTrigger;
  disabled?: boolean;
  onSelect(request: ValidateTriggerRequest): void;
  runtime: AutomationTriggerRuntime;
}) {
  const { t } = useTranslation();
  const isRtl = useDirection() === "rtl";
  const authorization = contribution.authorization;
  const needsAuthorization = authorization && authorization.configured === false;
  const content = (
    <>
      <ExtensionIcon icon={contribution.icon} className="size-3.5" />
      {contribution.name}
    </>
  );

  if (needsAuthorization) {
    return (
      <Tooltip delayDuration={300}>
        <TooltipTrigger asChild>
          <span className="flex w-full min-w-0">
            <DropdownMenuItem disabled className="gap-2">
              {content}
            </DropdownMenuItem>
          </span>
        </TooltipTrigger>
        <TooltipContent side={isRtl ? "left" : "right"} sideOffset={8}>
          <span>
            {renderAuthorizationRequiredHint(
              t("automations.trigger.authorizationRequired", { name: contribution.name }),
              () => runtime.openExtensionDetails(contribution.extensionId),
            )}
          </span>
        </TooltipContent>
      </Tooltip>
    );
  }

  if (contribution.configuration !== "menu") {
    return (
      <DropdownMenuItem
        disabled={disabled}
        className="gap-2"
        onSelect={() => {
          onSelect({ kind: contribution.kind, config: {} });
        }}
      >
        {content}
      </DropdownMenuItem>
    );
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={disabled} className="gap-2">
        {content}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className={cn(DESKTOP_OVERLAY_LIST_CONTENT, DESKTOP_OVERLAY_LIST_SHELL, "z-[130] w-72")}
      >
        <AutomationTriggerMenuPage
          contribution={contribution}
          path={[]}
          disabled={disabled}
          onSelect={onSelect}
          runtime={runtime}
        />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

type TriggerMenuPageState = {
  key: string;
  items: AutomationTriggerMenuItem[];
  hasMore: boolean;
  searchPlaceholder?: string;
  loading: boolean;
  loadingMore: boolean;
  error: boolean;
};

function AutomationTriggerMenuPage({
  contribution,
  path,
  disabled,
  onSelect,
  runtime,
}: {
  contribution: ContributedTrigger;
  path: string[];
  disabled?: boolean;
  onSelect(request: ValidateTriggerRequest): void;
  runtime: AutomationTriggerRuntime;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const sessionIdRef = useRef("");
  const generationRef = useRef(0);
  const nextPageRef = useRef(1);
  const searchRef = useRef<HTMLInputElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pathKey = JSON.stringify(path);
  const queryKey = `${contribution.kind}\u0000${pathKey}\u0000${debouncedQuery}`;
  const [pageState, setPageState] = useState<TriggerMenuPageState>({
    key: queryKey,
    items: [],
    hasMore: false,
    loading: true,
    loadingMore: false,
    error: false,
  });

  const isCurrentKey = pageState.key === queryKey;
  const items = isCurrentKey ? pageState.items : [];
  const hasMore = isCurrentKey && pageState.hasMore;
  const loading = isCurrentKey ? pageState.loading : true;
  const loadingMore = isCurrentKey ? pageState.loadingMore : false;
  const error = isCurrentKey ? pageState.error : false;

  useLayoutEffect(() => {
    if (loading) return;
    // Only move focus from the opening trigger or the menu holding focus
    // during a retry. The user may have moved elsewhere while waiting.
    const menu = listRef.current?.closest<HTMLElement>('[role="menu"][data-open]');
    if (menu?.dataset.modality !== "keyboard") return;
    const active = menu.ownerDocument.activeElement;
    if (active !== menu && active?.getAttribute("aria-controls") !== menu.id) return;
    const target =
      searchRef.current ??
      menu.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])');
    target?.focus({ preventScroll: true });
  }, [loading]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), query.trim() ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [query]);

  const applyResolvedPage = useCallback(
    (
      generation: number,
      requestKey: string,
      page: number,
      append: boolean,
      result: TriggerMenuPage,
    ) => {
      if (generation !== generationRef.current) return;
      nextPageRef.current = page + 1;
      setPageState((current) => ({
        key: requestKey,
        items:
          append && current.key === requestKey ? [...current.items, ...result.items] : result.items,
        hasMore: result.hasMore ?? false,
        // Each mounted submenu owns one path. Keep its search field mounted
        // through pending requests, pagination and recoverable errors.
        searchPlaceholder: result.searchPlaceholder ?? current.searchPlaceholder,
        loading: false,
        loadingMore: false,
        error: false,
      }));
    },
    [],
  );

  const applyFailedPage = useCallback((generation: number, requestKey: string, append: boolean) => {
    if (generation !== generationRef.current) return;
    setPageState((current) => ({
      key: requestKey,
      items: append && current.key === requestKey ? current.items : [],
      hasMore: append && current.key === requestKey && current.hasMore,
      searchPlaceholder: current.searchPlaceholder,
      loading: false,
      loadingMore: false,
      error: true,
    }));
  }, []);

  const resolveMenuPage = useEffectEvent((page: number) =>
    runtime.resolveMenu({
      kind: contribution.kind,
      sessionId: sessionIdRef.current,
      path,
      query: debouncedQuery,
      page,
    }),
  );

  const loadNextPage = useEffectEvent(() => {
    const generation = ++generationRef.current;
    const page = nextPageRef.current;
    const requestKey = queryKey;
    setPageState((current) => ({
      ...current,
      key: requestKey,
      loadingMore: true,
      error: false,
    }));
    void resolveMenuPage(page).then(
      (result) => applyResolvedPage(generation, requestKey, page, true, result),
      () => applyFailedPage(generation, requestKey, true),
    );
  });

  const handleRetry = () => {
    const target = searchRef.current ?? listRef.current?.closest<HTMLElement>('[role="menu"]');
    target?.focus({ preventScroll: true });
    const generation = ++generationRef.current;
    const requestKey = queryKey;
    nextPageRef.current = 1;
    setPageState({
      searchPlaceholder: pageState.searchPlaceholder,
      key: requestKey,
      items: [],
      hasMore: false,
      loading: true,
      loadingMore: false,
      error: false,
    });
    void runtime
      .resolveMenu({
        kind: contribution.kind,
        sessionId: sessionIdRef.current,
        path,
        query: debouncedQuery,
        page: 1,
      })
      .then(
        (result) => applyResolvedPage(generation, requestKey, 1, false, result),
        () => applyFailedPage(generation, requestKey, false),
      );
  };

  const cancelMenuSession = useEffectEvent((sessionId: string) => {
    void runtime.cancelMenu({ sessionId }).catch(() => undefined);
  });

  useEffect(() => {
    // A sandboxed HTTP page can use getRandomValues even outside a secure context.
    const sessionId = crypto.getRandomValues(new Uint32Array(4)).join("-");
    sessionIdRef.current = sessionId;
    return () => {
      cancelMenuSession(sessionId);
    };
  }, []);

  useEffect(() => {
    const generation = ++generationRef.current;
    nextPageRef.current = 1;
    void resolveMenuPage(1).then(
      (result) => applyResolvedPage(generation, queryKey, 1, false, result),
      () => applyFailedPage(generation, queryKey, false),
    );
    return () => {
      generationRef.current += 1;
    };
  }, [applyFailedPage, applyResolvedPage, queryKey]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore || loadingMore || error) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        loadNextPage();
      }
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, error]);

  const { searchPlaceholder } = pageState;

  return (
    <>
      {searchPlaceholder ? (
        <div className={DESKTOP_OVERLAY_LIST_FILTER_HEADER}>
          <Input
            ref={searchRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={searchPlaceholder}
            className={DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST}
            onKeyDown={(event) => {
              const { key } = event;
              const canEnterResults =
                (key === "ArrowDown" || key === "ArrowUp") &&
                !loading &&
                query.trim() === debouncedQuery;
              if (
                !event.nativeEvent.isComposing &&
                (canEnterResults || key === "Escape" || key === "Tab")
              )
                return;
              event.stopPropagation();
            }}
            autoComplete="off"
          />
        </div>
      ) : null}
      <ScrollArea
        ref={listRef}
        type="always"
        className={DESKTOP_OVERLAY_LIST_SCROLL_AREA}
        onWheel={stopOverlayScrollPropagation}
        onTouchMove={stopOverlayScrollPropagation}
      >
        <div className={DESKTOP_OVERLAY_LIST_LIST_PADDING}>
          {loading ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">{t("common.loading")}</p>
          ) : error ? (
            <div className="flex items-center justify-between gap-2 px-2 py-3 text-xs">
              <span className="text-destructive">{t("automations.trigger.triggerLoadFailed")}</span>
              <DropdownMenuItem
                className="w-auto p-0 text-link focus:text-link"
                closeOnSelect={false}
                onSelect={handleRetry}
              >
                {t("common.retry")}
              </DropdownMenuItem>
            </div>
          ) : items.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">
              {t("automations.trigger.triggerEmpty")}
            </p>
          ) : (
            items.map((item) => (
              <AutomationTriggerMenuNode
                key={item.id}
                contribution={contribution}
                item={item}
                path={path}
                disabled={disabled}
                onSelect={onSelect}
                runtime={runtime}
              />
            ))
          )}
          {hasMore && !error ? (
            <div ref={sentinelRef} className="px-2 py-2 text-xs text-muted-foreground">
              {loadingMore ? t("common.loading") : null}
            </div>
          ) : null}
        </div>
      </ScrollArea>
    </>
  );
}

function AutomationTriggerMenuNode({
  contribution,
  item,
  path,
  disabled,
  onSelect,
  runtime,
}: {
  contribution: ContributedTrigger;
  item: AutomationTriggerMenuItem;
  path: string[];
  disabled?: boolean;
  onSelect(request: ValidateTriggerRequest): void;
  runtime: AutomationTriggerRuntime;
}) {
  const label = item.label;
  const content = (
    <>
      {item.icon ? <ExtensionIcon icon={item.icon} className="size-3.5" /> : null}
      <span className="min-w-0 truncate">{label}</span>
    </>
  );
  if (item.action === "submenu") {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger
          disabled={disabled || item.disabled}
          className={DESKTOP_OVERLAY_LIST_SUB_TRIGGER}
        >
          {content}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="z-[140] p-0">
          <AutomationTriggerMenuPage
            contribution={contribution}
            path={[...path, item.id]}
            disabled={disabled}
            onSelect={onSelect}
            runtime={runtime}
          />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }
  return (
    <DropdownMenuItem
      disabled={disabled || item.disabled}
      className="text-xs"
      title={item.description}
      onSelect={() => {
        onSelect({ kind: contribution.kind, config: item.config });
      }}
    >
      {content}
    </DropdownMenuItem>
  );
}
