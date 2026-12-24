import { isElectronHostBridgeAvailable } from "@/adapters/electron";
import { getWebClientViewingSessionId } from "@/adapters/web";
import type { SettingsFormState } from "@/components/settings/types";
import type { HostApi } from "@/host-api";
import { writeComposerDraft } from "@/lib/composer-draft-store";
import i18n from "@/lib/i18n";
import { resolveWorkspaceDisplayLabel } from "@spiritagent/ui/chrome/workspace-display-label";
import type {
  AskQuestionsAnswer,
  AskQuestionsQuestionSpec,
  AskQuestionsRequest,
  AskQuestionsResult,
  DesktopSnapshot,
  PollRequest,
  UpdateConfigRequest,
} from "@spiritagent/api/types";
import {
  composerAttachmentViewFromPath,
  type ComposerLocalFileAttachmentView,
  type RichSegment,
} from "@spiritagent/ui/composer";

export const GIT_STATE_POLL_INTERVAL_MS = 5_000;
/** Snapshot poll interval while a remote Web client is busy; turn advancement is driven by the host pump, poll only fetches snapshots. */
export const WEB_BUSY_POLL_INTERVAL_MS = 150;
export const COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS = 400;

export type BusyAction =
  | ""
  | "bootstrap"
  | "send"
  | "continue"
  | "rewind"
  | "fork"
  | "side-chat"
  | "approve"
  | "workspaceTrust"
  | "questions"
  | "reset"
  | "session"
  | "session-mutation"
  | "models"
  | "modelsPreview"
  | "mcps"
  | "hooks"
  | "skills"
  | "rules"
  | "extensions"
  | "extensionsImport"
  | "git"
  | "remoteControl";

export function isSessionNavigationAction(action: BusyAction): boolean {
  return (
    action === "session" || action === "session-mutation" || action === "fork" || action === "reset"
  );
}

export interface QuestionDraft {
  selectedOptionIds: string[];
  customText: string;
}

export type SessionUiState = {
  composerSegments: RichSegment[];
  questionDrafts: Record<string, QuestionDraft>;
  localFilePaths: string[];
};

export type CheckoutGitBranchResult =
  | { ok: true }
  | { ok: false; reason: "local-changes" }
  | { ok: false; reason: "error" };

export type ApplySnapshotOptions = {
  fromFullPush?: boolean;
  navGeneration?: number;
  focusSessionId?: string;
  fromWorkspaceSwitch?: boolean;
  fromLocaleCommit?: boolean;
  committedUiLocale?: string;
  skipSessionListRefresh?: boolean;
};

export type PendingSessionNavigation = {
  kind: "reset" | "open" | "fork" | "delete";
  promise: Promise<boolean>;
};

export function pathsFromComposerAttachments(
  attachments: readonly ComposerLocalFileAttachmentView[],
): string[] {
  return attachments.map((attachment) => attachment.path);
}

export function attachmentsFromPaths(paths: readonly string[]): ComposerLocalFileAttachmentView[] {
  return paths.map((filePath) => composerAttachmentViewFromPath(filePath));
}

export function persistSessionUiDraft(
  sessionKey: string,
  state: Pick<SessionUiState, "localFilePaths" | "composerSegments">,
): void {
  writeComposerDraft(sessionKey, {
    localFilePaths: state.localFilePaths,
    segments: state.composerSegments,
  });
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function errorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

export function isWebHostAuthError(error: unknown): boolean {
  return errorCode(error) === "TOKEN_REQUIRED" || errorStatus(error) === 401;
}

export function isCheckoutBlockedByLocalChanges(error: unknown): boolean {
  if (errorCode(error) === "GIT_CHECKOUT_LOCAL_CHANGES") {
    return true;
  }
  const message = describeError(error);
  return (
    /local changes to the following files would be overwritten by checkout/i.test(message) ||
    /please commit your changes or stash them before you switch branches/i.test(message) ||
    message.includes(i18n.t("error.uncommittedChangesBlockCheckout"))
  );
}

export function sanitizeGitErrorMessage(error: unknown): string {
  return describeError(error)
    .replace(/^Error invoking remote method 'desktop:invoke': Error: /u, "")
    .replace(/^Error invoking remote method 'desktop:invoke': /u, "");
}

export function updateConfigFromSettingsForm(
  s: SettingsFormState,
  webHost: NonNullable<UpdateConfigRequest["webHost"]>,
): UpdateConfigRequest {
  return {
    activeModel: s.activeModel,
    imageGenerationModel: s.imageGenerationModel,
    videoGenerationModel: s.videoGenerationModel,
    secondaryLanguageModel: s.secondaryLanguageModel,
    translucency: s.translucency,
    composerPredictions: s.composerPredictions !== false,
    systemNotifications: s.systemNotifications,
    trayIcon: s.trayIcon,
    onboardingCompleted: s.onboardingCompleted,
    webHost,
    dreams: {
      enabled: s.dreamEnabled,
      clearCollectorModel: true,
      debugMode: s.dreamDebugMode,
    },
    agents: {
      lsp: {
        enabled: s.lspEnabled,
      },
      attribution: {
        commit: {
          enabled: s.commitAttributionEnabled,
        },
        pr: {
          enabled: s.prAttributionEnabled,
        },
      },
      webFetch: {
        enabled: s.webFetchEnabled,
      },
    },
    ...(s.uiLocale.trim() ? { uiLocale: s.uiLocale.trim() } : { uiLocale: undefined }),
  };
}

export function emptyQuestionDraft(): QuestionDraft {
  return {
    selectedOptionIds: [],
    customText: "",
  };
}

export function buildAskQuestionsAnswer(
  question: AskQuestionsQuestionSpec,
  draft: QuestionDraft,
): AskQuestionsAnswer {
  const validOptionIds = new Set(question.options.map((option) => option.id));
  const selectedOptionIds = Array.from(new Set(draft.selectedOptionIds)).filter((id) =>
    validOptionIds.has(id),
  );
  const customText = draft.customText.trim();

  return {
    questionId: question.id,
    selectedOptionIds,
    ...(customText ? { customText } : {}),
  };
}

export function buildAskQuestionsResult(
  request: AskQuestionsRequest,
  drafts: Record<string, QuestionDraft>,
): { result?: AskQuestionsResult; error?: string } {
  const answers = request.questions.map((question) =>
    buildAskQuestionsAnswer(question, drafts[question.id] ?? emptyQuestionDraft()),
  );

  return {
    result: {
      status: "answered",
      answers,
    },
  };
}

export function shouldRefreshDreamSessions(prev: DesktopSnapshot, next: DesktopSnapshot): boolean {
  if (!next.dreams.settings.debugMode) {
    return false;
  }

  return (
    prev.dreams.collector.state !== next.dreams.collector.state ||
    prev.dreams.collector.processedCount !== next.dreams.collector.processedCount ||
    prev.dreams.collector.lastSuccessAtUnixMs !== next.dreams.collector.lastSuccessAtUnixMs
  );
}

export function isRemoteWebHostClient(apiKind: string | null | undefined): boolean {
  if (apiKind === "web") {
    return true;
  }
  if (apiKind === "electron") {
    return false;
  }
  return typeof window !== "undefined" && !isElectronHostBridgeAvailable();
}

export function webPollRequestForSnapshot(
  apiKind: string | null | undefined,
  snapshot: DesktopSnapshot | null | undefined,
  viewingSessionId?: string,
): PollRequest | undefined {
  if (!isRemoteWebHostClient(apiKind)) {
    return undefined;
  }
  const sessionId =
    viewingSessionId?.trim() ||
    getWebClientViewingSessionId().trim() ||
    snapshot?.activeSession?.sessionId?.trim();
  return sessionId ? { sessionId } : undefined;
}

export function snapshotIncludesWorkspaceDoodleVariants(
  snapshot:
    | Pick<DesktopSnapshot, "workspaceRoot" | "workspaceBinding" | "availableWorkspaces">
    | null
    | undefined,
): boolean {
  return (
    resolveWorkspaceDisplayLabel(
      snapshot?.workspaceRoot ?? "",
      snapshot?.workspaceBinding ?? "project",
      snapshot?.availableWorkspaces ?? [],
    ) !== null
  );
}

export function requireApi(api: HostApi | null, message = i18n.t("error.hostNotReady")): HostApi {
  if (!api) {
    throw new Error(message);
  }
  return api;
}

export function withApi<T>(api: HostApi | null, fallback: T, fn: (host: HostApi) => T): T {
  return api ? fn(api) : fallback;
}
