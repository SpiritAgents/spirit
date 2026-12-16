import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import {
  DarwinPinnedTopChrome,
  HistoryNavigationButtons,
} from "@spiritagent/ui/chrome/history-navigation-buttons";
import { ThreadSidebarToggleButton } from "@spiritagent/ui/chrome/thread-sidebar-toggle-button";
import { Blocks, Settings } from "lucide-react";

import { DesktopMacTrafficLights } from "@/components/desktop-mac-traffic-lights";
import { DesktopConversationPreview } from "@/components/desktop-conversation-preview";
import { DesktopModelsPreview } from "@/components/desktop-models-preview";
import { DesktopLayoutChromeBar } from "@/components/layout/desktop-layout-chrome-bar";
import {
  HistoryBackShortcutKbd,
  HistoryForwardShortcutKbd,
  ThreadSidebarShortcutKbd,
} from "@/components/layout/desktop-shortcut-kbds";
import { ThreadSidebar, type SettingsSidebarTab } from "@/components/thread-sidebar";
import { ThreadSidebarShell } from "@/components/thread-sidebar-shell";
import { WorkspaceToolsDock } from "@/components/workspace-tools-panel";
import { EmptyCard } from "@spiritagent/ui/empty";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { Messages } from "@/i18n/messages";
import { useI18n } from "@/i18n/provider";
import { useTranslation } from "@/lib/desktop-preview-i18n";
import {
  NESTED_THREAD_SIDEBAR_MAX_WIDTH_PX,
  NESTED_THREAD_SIDEBAR_MIN_WIDTH_PX,
  NESTED_THREAD_SIDEBAR_WIDTH_PX,
  threadSidebarShellWidth,
} from "@/lib/desktop-chrome";
import {
  readWorkspaceToolsWidthPx,
  computeDesignModeWorkspaceToolsWidthPx,
} from "@/lib/layout-prefs";
import {
  INITIAL_DESIGN_MODE_DEMO_STATE,
  type DesignModeDemoState,
} from "@/lib/design-mode-demo-state";
import { cn } from "@spiritagent/ui/cn";
import {
  ThreadSidebarChromeProvider,
  useThreadSidebarChrome,
} from "@/contexts/thread-sidebar-chrome-context";
import { DesktopPreviewDensityProvider } from "@/contexts/desktop-preview-density-context";
import type {
  ModelCatalogHint,
  ModelEffortSelection,
  ModelPickerModelProfile,
  ModelRef,
} from "@spiritagent/ui/model-picker";
import type {
  DesktopWorkspaceBinding,
  PlanSnapshot,
  SessionListItem,
  WorkspaceExplorerEntry,
  WorkspaceExplorerListResult,
} from "@/types/spirit-desktop";

type SurfaceMode = "conversation" | "settings" | "marketplace";
type NonSettingsSurface = "conversation" | "marketplace";
type DemoVariant = "default" | "agentPlan" | "designMode";
type InitialSessionKey = "new" | "hero" | "landing" | "agent" | "design";

export type SpiritDesktopWindowProps = {
  initialSurface?: SurfaceMode;
  initialSettingsTab?: SettingsSidebarTab;
  demoVariant?: DemoVariant;
  initialPlanMode?: boolean;
  initialWorkspaceToolsOpen?: boolean;
  initialSessionKey?: InitialSessionKey;
  demoPlaybackActive?: boolean;
  demoStaticSnapshot?: "defaultEnd";
  className?: string;
  viewportClassName?: string;
  useTranslucency?: boolean;
  heroBaseTone?: boolean;
  /** Smaller typography for in-browser nested previews (fonts only, not layout scale). */
  nestedPreview?: boolean;
};

type AvailableWorkspace = {
  label: string;
  path: string;
};

type WorkspacePreviewState = {
  branch: string;
  tree: Record<string, WorkspaceExplorerEntry[]>;
  texts: Record<string, string>;
};

const SITE_WORKSPACE_ROOT = "D:\\Spirit";
const DESKTOP_WORKSPACE_ROOT = "D:\\Spirit\\desktop";

const INITIAL_MOCK_MODELS: ModelPickerModelProfile[] = [
  {
    name: "GPT-6.3 Astra",
    providerId: "openai",
    ref: { providerId: "openai", name: "GPT-6.3 Astra" },
    effort: "high",
    profile: {
      effort: {
        values: ["low", "medium", "high", "xhigh"],
        default: "high",
      },
      contextLength: 272_000,
      outputLimit: 128_000,
    },
  },
  {
    name: "DeepSeek V4 Pro",
    providerId: "deepseek",
    ref: { providerId: "deepseek", name: "DeepSeek V4 Pro" },
    effort: "medium",
    profile: {
      effort: {
        values: ["low", "medium", "high"],
        default: "medium",
      },
      contextLength: 256_000,
      outputLimit: 64_000,
    },
  },
];

const MOCK_MODEL_CATALOG_HINTS: ModelCatalogHint[] = [
  {
    providerId: "openai",
    modelIds: ["GPT-6.3 Astra"],
    fetchedAtUnixMs: 1_775_500_000_000,
  },
  {
    providerId: "deepseek",
    modelIds: ["DeepSeek V4 Pro"],
    fetchedAtUnixMs: 1_775_500_000_000,
  },
];

const INITIAL_WORKSPACES: AvailableWorkspace[] = [
  { label: "Spirit", path: SITE_WORKSPACE_ROOT },
  { label: "desktop", path: DESKTOP_WORKSPACE_ROOT },
];

function createSitePreview(copy: Messages["desktop"]["previews"]): WorkspacePreviewState {
  return {
    branch: "main",
    tree: {
      "": [
        { name: "src", kind: "dir" },
        { name: "public", kind: "dir" },
        { name: "package.json", kind: "file" },
        { name: "vite.config.ts", kind: "file" },
        { name: "README.md", kind: "file" },
      ],
      src: [
        { name: "App.tsx", kind: "file" },
        { name: "main.tsx", kind: "file" },
        { name: "index.css", kind: "file" },
        { name: "components", kind: "dir" },
      ],
      "src/components": [
        { name: "hero.tsx", kind: "file" },
        { name: "spirit-desktop-window.tsx", kind: "file" },
        { name: "ui", kind: "dir" },
      ],
      "src/components/ui": [
        { name: "button.tsx", kind: "file" },
        { name: "dropdown-menu.tsx", kind: "file" },
        { name: "scroll-area.tsx", kind: "file" },
      ],
      public: [{ name: "favicon.svg", kind: "file" }],
    },
    texts: {
      "package.json": `{
  "name": "spirit",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build"
  }
}`,
      "vite.config.ts": `import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
})
`,
      "README.md": `# Spirit

${copy.siteReadmeDescription}
`,
      "src/App.tsx": `import { Hero } from './components/hero'

export default function App() {
  return <Hero />
}
`,
      "src/main.tsx": `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
`,
      "src/index.css": `html, body, #root {
  min-height: 100%;
  background: #0a0a0a;
}
`,
      "src/components/hero.tsx": `import { SpiritDesktopWindow } from './spirit-desktop-window'

export function Hero() {
  return <SpiritDesktopWindow />
}
`,
      "src/components/spirit-desktop-window.tsx": `export function SpiritDesktopWindow() {
  return <div>Desktop hero preview</div>
}
`,
      "src/components/ui/button.tsx": `export function Button() {
  return null
}
`,
      "src/components/ui/dropdown-menu.tsx": `export function DropdownMenu() {
  return null
}
`,
      "src/components/ui/scroll-area.tsx": `export function ScrollArea() {
  return null
}
`,
      "public/favicon.svg": `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"></svg>`,
    },
  };
}

function createDesktopPreview(copy: Messages["desktop"]["previews"]): WorkspacePreviewState {
  return {
    branch: "feature/desktop-hero",
    tree: {
      "": [
        { name: "src", kind: "dir" },
        { name: "electron", kind: "dir" },
        { name: "package.json", kind: "file" },
        { name: "README.md", kind: "file" },
      ],
      src: [
        { name: "App.tsx", kind: "file" },
        { name: "styles.css", kind: "file" },
        { name: "components", kind: "dir" },
      ],
      "src/components": [
        { name: "desktop-mac-traffic-lights.tsx", kind: "file" },
        { name: "thread-sidebar.tsx", kind: "file" },
        { name: "workspace-tools-panel.tsx", kind: "file" },
      ],
      electron: [
        { name: "main.ts", kind: "file" },
        { name: "preload.ts", kind: "file" },
      ],
    },
    texts: {
      "package.json": `{
  "name": "spirit-desktop",
  "private": true,
  "type": "module"
}`,
      "README.md": `# Spirit Desktop

${copy.desktopReadmeDescription}
`,
      "src/App.tsx": `export default function App() {
  return <div className="desktop-shell" />
}
`,
      "src/styles.css": `html.dark {
  color-scheme: dark;
}
`,
      "src/components/desktop-mac-traffic-lights.tsx": `export function DesktopMacTrafficLights() {
  return null
}
`,
      "src/components/thread-sidebar.tsx": `export function ThreadSidebar() {
  return null
}
`,
      "src/components/workspace-tools-panel.tsx": `export function WorkspaceToolsDock() {
  return null
}
`,
      "electron/main.ts": `export function createMainWindow() {
  return null
}
`,
      "electron/preload.ts": `export const preload = true
`,
    },
  };
}

function createInitialSessions(copy: Messages["desktop"]["previews"]): SessionListItem[] {
  return [
    {
      path: `${SITE_WORKSPACE_ROOT}\\.spirit\\sessions\\hero-preview.json`,
      displayName: copy.heroSession,
      modifiedAtUnixMs: 1_775_499_100_000,
      workspaceRoot: SITE_WORKSPACE_ROOT,
    },
    {
      path: `${SITE_WORKSPACE_ROOT}\\.spirit\\sessions\\landing-polish.json`,
      displayName: copy.landingSession,
      modifiedAtUnixMs: 1_775_498_700_000,
      workspaceRoot: SITE_WORKSPACE_ROOT,
    },
    {
      path: `${SITE_WORKSPACE_ROOT}\\.spirit\\sessions\\agent-plan.json`,
      displayName: copy.agentSession,
      modifiedAtUnixMs: 1_775_499_400_000,
      workspaceRoot: SITE_WORKSPACE_ROOT,
    },
    {
      path: `${SITE_WORKSPACE_ROOT}\\.spirit\\sessions\\design-copy.json`,
      displayName: copy.designSession,
      modifiedAtUnixMs: 1_775_499_550_000,
      workspaceRoot: SITE_WORKSPACE_ROOT,
    },
    {
      path: `${DESKTOP_WORKSPACE_ROOT}\\.spirit\\sessions\\desktop-runtime.json`,
      displayName: copy.desktopSession,
      modifiedAtUnixMs: 1_775_498_100_000,
      workspaceRoot: DESKTOP_WORKSPACE_ROOT,
    },
  ];
}

function resolveInitialSessionPath(
  sessions: SessionListItem[],
  sessionKey: InitialSessionKey | undefined,
): string | null {
  if (sessionKey === "new" || !sessions.length) {
    return null;
  }
  if (sessionKey === "agent") {
    return (
      sessions.find((session) => session.path.includes("agent-plan"))?.path ??
      sessions[0]?.path ??
      null
    );
  }
  if (sessionKey === "design") {
    return (
      sessions.find((session) => session.path.includes("design-copy"))?.path ??
      sessions[0]?.path ??
      null
    );
  }
  if (sessionKey === "landing") {
    return (
      sessions.find((session) => session.path.includes("landing-polish"))?.path ??
      sessions[0]?.path ??
      null
    );
  }
  return sessions[0]?.path ?? null;
}

function clonePreview(preview: WorkspacePreviewState): WorkspacePreviewState {
  return {
    branch: preview.branch,
    tree: Object.fromEntries(
      Object.entries(preview.tree).map(([key, entries]) => [
        key,
        entries.map((entry) => ({ ...entry })),
      ]),
    ),
    texts: { ...preview.texts },
  };
}

function normalizeWorkspacePath(value: string): string {
  return value.replace(/\\/gu, "/").replace(/\/+$/gu, "").toLowerCase();
}

function sameWorkspacePath(left: string, right: string): boolean {
  return normalizeWorkspacePath(left) === normalizeWorkspacePath(right);
}

function deriveWorkspaceLabel(workspaceRoot: string): string {
  const normalized = workspaceRoot.replace(/\\/gu, "/").replace(/\/+$/gu, "");
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) || normalized : normalized;
}

function slugifySessionLabel(label: string): string {
  return (
    label
      .trim()
      .toLowerCase()
      .replace(/\s+/gu, "-")
      .replace(/[^a-z0-9-]/gu, "")
      .replace(/-+/gu, "-")
      .replace(/^-|-$/gu, "") || "session"
  );
}

function sortSessionsNewestFirst(sessions: SessionListItem[]): SessionListItem[] {
  return [...sessions].sort((left, right) => right.modifiedAtUnixMs - left.modifiedAtUnixMs);
}

function buildSessionPath(workspaceRoot: string, label: string, stamp: number): string {
  return `${workspaceRoot}\\.spirit\\sessions\\${slugifySessionLabel(label)}-${stamp}.json`;
}

function createPreviewForWorkspace(
  root: string,
  copy: Messages["desktop"]["previews"],
): WorkspacePreviewState {
  const label = deriveWorkspaceLabel(root);
  return {
    branch: "preview",
    tree: {
      "": [
        { name: "README.md", kind: "file" },
        { name: "notes", kind: "dir" },
      ],
      notes: [{ name: "overview.md", kind: "file" }],
    },
    texts: {
      "README.md": `# ${label}\n\n${copy.generatedWorkspaceDescription(label)}\n`,
      "notes/overview.md": `${copy.generatedWorkspaceOverview(root)}\n`,
    },
  };
}

function createSession(workspaceRoot: string, label: string): SessionListItem {
  const stamp = Date.now();
  return {
    path: buildSessionPath(workspaceRoot, label, stamp),
    displayName: label,
    modifiedAtUnixMs: stamp,
    workspaceRoot,
  };
}

function PreviewSurfacePlaceholder({
  icon,
  title,
  baseToneClassName,
}: {
  icon: ReactNode;
  title: string;
  baseToneClassName?: string;
}) {
  return (
    <div className={cn("relative min-h-0 flex-1", baseToneClassName ?? "bg-background")}>
      <EmptyCard
        className="absolute inset-0 flex flex-col items-center justify-center"
        icon={icon}
        title={title}
      />
    </div>
  );
}

export function SpiritDesktopWindow({
  initialSurface = "conversation",
  initialSettingsTab = "basic",
  demoVariant = "default",
  initialPlanMode = false,
  initialWorkspaceToolsOpen,
  initialSessionKey,
  demoPlaybackActive = true,
  demoStaticSnapshot,
  className,
  viewportClassName,
  useTranslucency = false,
  heroBaseTone = false,
  nestedPreview = false,
}: SpiritDesktopWindowProps) {
  const { messages } = useI18n();
  const agentDemoCopy = messages.desktop.conversation.agentDemo;
  const sitePreview = useMemo(
    () => createSitePreview(messages.desktop.previews),
    [messages.desktop.previews],
  );
  const desktopPreview = useMemo(
    () => createDesktopPreview(messages.desktop.previews),
    [messages.desktop.previews],
  );
  const initialSessions = useMemo(
    () => createInitialSessions(messages.desktop.previews),
    [messages.desktop.previews],
  );
  const [windowRootElement, setWindowRootElement] = useState<HTMLDivElement | null>(null);
  const [availableWorkspaces, setAvailableWorkspaces] =
    useState<AvailableWorkspace[]>(INITIAL_WORKSPACES);
  const [workspacePreviews, setWorkspacePreviews] = useState<Record<string, WorkspacePreviewState>>(
    () => ({
      [normalizeWorkspacePath(SITE_WORKSPACE_ROOT)]: clonePreview(sitePreview),
      [normalizeWorkspacePath(DESKTOP_WORKSPACE_ROOT)]: clonePreview(desktopPreview),
    }),
  );
  const [workspaceRoot, setWorkspaceRoot] = useState(SITE_WORKSPACE_ROOT);
  const [workspaceBinding, setWorkspaceBinding] = useState<DesktopWorkspaceBinding>("project");
  const [sessions, setSessions] = useState<SessionListItem[]>(() =>
    sortSessionsNewestFirst(initialSessions),
  );
  const [activeSessionPath, setActiveSessionPath] = useState<string | null>(() =>
    resolveInitialSessionPath(
      initialSessions,
      initialSessionKey ?? (demoVariant === "agentPlan" ? "agent" : "hero"),
    ),
  );
  const [activeSurface, setActiveSurface] = useState<SurfaceMode>(initialSurface);
  const [lastNonSettingsSurface, setLastNonSettingsSurface] = useState<NonSettingsSurface>(
    initialSurface === "marketplace" ? "marketplace" : "conversation",
  );
  const [settingsTab, setSettingsTab] = useState<SettingsSidebarTab>(initialSettingsTab);
  const [threadSidebarOpen, setThreadSidebarOpen] = useState(() => {
    if (demoVariant === "agentPlan" || demoVariant === "designMode") {
      return false;
    }
    // Deterministic SSR/client snapshot; viewport adjustments run after mount.
    return true;
  });
  const [workspaceToolsOpen, setWorkspaceToolsOpen] = useState(() => {
    if (initialWorkspaceToolsOpen !== undefined) {
      return initialWorkspaceToolsOpen;
    }
    if (demoVariant === "agentPlan") {
      return false;
    }
    if (demoVariant === "designMode") {
      return true;
    }
    // Deterministic SSR/client snapshot; viewport adjustments run after mount.
    return initialSurface === "conversation";
  });
  const [workspaceToolsWidthPx, setWorkspaceToolsWidthPx] = useState(() =>
    readWorkspaceToolsWidthPx(),
  );
  const [models, setModels] = useState<ModelPickerModelProfile[]>(INITIAL_MOCK_MODELS);
  const [activeModel, setActiveModel] = useState(INITIAL_MOCK_MODELS[0]?.name ?? "");
  const handleModelEffortSelect = useCallback((ref: ModelRef, effort: ModelEffortSelection) => {
    setModels((current) =>
      current.map((model) =>
        model.ref.providerId === ref.providerId && model.ref.name === ref.name
          ? { ...model, effort }
          : model,
      ),
    );
  }, []);
  const [planMode, setPlanMode] = useState(initialPlanMode);
  const [planSnapshot, setPlanSnapshot] = useState<PlanSnapshot>(() => ({
    path: agentDemoCopy.planPath,
    exists: false,
    content: "",
  }));
  const [planRevealNonce, setPlanRevealNonce] = useState(0);
  const [planPreviewContent, setPlanPreviewContent] = useState("");
  const [designModeDemoState, setDesignModeDemoState] = useState<DesignModeDemoState>(
    INITIAL_DESIGN_MODE_DEMO_STATE,
  );
  const designModeUserInteractRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const narrowMedia = window.matchMedia("(max-width: 639px)");
    const compactMedia = window.matchMedia("(max-width: 1119px)");

    const handleNarrowChange = () => {
      if (narrowMedia.matches) {
        setThreadSidebarOpen(false);
        setWorkspaceToolsOpen(false);
      }
    };
    const handleCompactChange = () => {
      if (compactMedia.matches) {
        setWorkspaceToolsOpen(false);
      }
    };

    handleNarrowChange();
    handleCompactChange();

    narrowMedia.addEventListener("change", handleNarrowChange);
    compactMedia.addEventListener("change", handleCompactChange);
    return () => {
      narrowMedia.removeEventListener("change", handleNarrowChange);
      compactMedia.removeEventListener("change", handleCompactChange);
    };
  }, []);

  const conversationToolsRowRef = useCallback(
    (contentRow: HTMLDivElement | null) => {
      if (demoVariant !== "designMode" || !contentRow) {
        return;
      }

      const observer = new ResizeObserver(() => {
        const rowWidth = contentRow.clientWidth;
        if (rowWidth < 1) {
          return;
        }
        setWorkspaceToolsWidthPx(computeDesignModeWorkspaceToolsWidthPx(rowWidth));
      });
      observer.observe(contentRow);
      return () => observer.disconnect();
    },
    [demoVariant],
  );

  const previewKey = useMemo(() => normalizeWorkspacePath(workspaceRoot), [workspaceRoot]);
  const currentPreview = useMemo(
    () =>
      workspacePreviews[previewKey] ??
      createPreviewForWorkspace(workspaceRoot, messages.desktop.previews),
    [messages.desktop.previews, previewKey, workspacePreviews, workspaceRoot],
  );
  const currentBranch = currentPreview.branch;

  const ensureSessionForWorkspace = (nextWorkspaceRoot: string): string => {
    const existing = sessions.find((session) =>
      sameWorkspacePath(session.workspaceRoot, nextWorkspaceRoot),
    );
    if (existing) {
      return existing.path;
    }
    const newThread = createSession(nextWorkspaceRoot, messages.desktop.window.newThread);
    setSessions((current) => sortSessionsNewestFirst([newThread, ...current]));
    return newThread.path;
  };

  const handleSelectWorkspace = (nextWorkspaceRoot: string) => {
    setWorkspaceBinding("project");
    if (sameWorkspacePath(nextWorkspaceRoot, workspaceRoot)) {
      return;
    }
    const nextSessionPath = ensureSessionForWorkspace(nextWorkspaceRoot);
    setWorkspaceRoot(nextWorkspaceRoot);
    setActiveSessionPath(nextSessionPath);
    setActiveSurface("conversation");
    setLastNonSettingsSurface("conversation");
  };

  const handleSelectNoWorkspace = () => {
    setWorkspaceBinding("none");
    setActiveSurface("conversation");
    setLastNonSettingsSurface("conversation");
  };

  const handleAddWorkspace = () => {
    const nextIndex = availableWorkspaces.length + 1;
    const nextRoot = `${SITE_WORKSPACE_ROOT}\\playgrounds\\preview-${nextIndex}`;
    const nextWorkspace: AvailableWorkspace = {
      label: `preview-${nextIndex}`,
      path: nextRoot,
    };
    const preview = createPreviewForWorkspace(nextRoot, messages.desktop.previews);
    const nextSession = createSession(nextRoot, messages.desktop.window.newThread);

    setAvailableWorkspaces((current) => [...current, nextWorkspace]);
    setWorkspacePreviews((current) => ({
      ...current,
      [normalizeWorkspacePath(nextRoot)]: preview,
    }));
    setSessions((current) => sortSessionsNewestFirst([nextSession, ...current]));
    setWorkspaceBinding("project");
    setWorkspaceRoot(nextRoot);
    setActiveSessionPath(nextSession.path);
    setActiveSurface("conversation");
    setLastNonSettingsSurface("conversation");
  };

  const handleNewThread = () => {
    const nextSession = createSession(workspaceRoot, messages.desktop.window.newThread);
    setSessions((current) => sortSessionsNewestFirst([nextSession, ...current]));
    setActiveSessionPath(nextSession.path);
    setActiveSurface("conversation");
    setLastNonSettingsSurface("conversation");
  };

  const listExplorerChildren = useCallback(
    async (relativePath: string): Promise<WorkspaceExplorerListResult> => ({
      entries: currentPreview.tree[relativePath] ?? [],
    }),
    [currentPreview],
  );

  const contentBaseToneClassName = heroBaseTone
    ? "bg-background dark:bg-[#000000]"
    : "bg-background";
  const activeSessionTitle =
    sessions.find((session) => session.path === activeSessionPath)?.displayName ?? null;

  return (
    <DesktopPreviewDensityProvider nested={nestedPreview}>
      <TooltipProvider>
        <ThreadSidebarChromeProvider
          open={threadSidebarOpen}
          onOpenChange={setThreadSidebarOpen}
          defaultOpen={threadSidebarOpen}
          initialWidthPx={nestedPreview ? NESTED_THREAD_SIDEBAR_WIDTH_PX : undefined}
        >
          <SpiritDesktopWindowBody
            windowRootElement={windowRootElement}
            setWindowRootElement={setWindowRootElement}
            conversationToolsRowRef={conversationToolsRowRef}
            className={className}
            viewportClassName={viewportClassName}
            useTranslucency={useTranslucency}
            heroBaseTone={heroBaseTone}
            nestedPreview={nestedPreview}
            contentBaseToneClassName={contentBaseToneClassName}
            activeSurface={activeSurface}
            lastNonSettingsSurface={lastNonSettingsSurface}
            setActiveSurface={setActiveSurface}
            setLastNonSettingsSurface={setLastNonSettingsSurface}
            workspaceRoot={workspaceRoot}
            workspaceBinding={workspaceBinding}
            sessions={sessions}
            activeSessionPath={activeSessionPath}
            setActiveSessionPath={setActiveSessionPath}
            settingsTab={settingsTab}
            setSettingsTab={setSettingsTab}
            workspaceToolsOpen={workspaceToolsOpen}
            setWorkspaceToolsOpen={setWorkspaceToolsOpen}
            workspaceToolsWidthPx={workspaceToolsWidthPx}
            setWorkspaceToolsWidthPx={setWorkspaceToolsWidthPx}
            handleNewThread={handleNewThread}
            handleSelectWorkspace={handleSelectWorkspace}
            handleSelectNoWorkspace={handleSelectNoWorkspace}
            handleAddWorkspace={handleAddWorkspace}
            activeSessionTitle={activeSessionTitle}
            availableWorkspaces={availableWorkspaces}
            models={models}
            activeModel={activeModel}
            setActiveModel={setActiveModel}
            onModelEffortSelect={handleModelEffortSelect}
            planMode={planMode}
            setPlanMode={setPlanMode}
            demoVariant={demoVariant}
            demoPlaybackActive={demoPlaybackActive}
            demoStaticSnapshot={demoStaticSnapshot}
            planSnapshot={planSnapshot}
            planRevealNonce={planRevealNonce}
            planPreviewContent={planPreviewContent}
            setPlanSnapshot={setPlanSnapshot}
            setPlanRevealNonce={setPlanRevealNonce}
            setPlanPreviewContent={setPlanPreviewContent}
            designModeDemoState={designModeDemoState}
            setDesignModeDemoState={setDesignModeDemoState}
            designModeUserInteractRef={designModeUserInteractRef}
            listExplorerChildren={listExplorerChildren}
            currentBranch={currentBranch}
            messages={messages}
          />
        </ThreadSidebarChromeProvider>
      </TooltipProvider>
    </DesktopPreviewDensityProvider>
  );
}

type SpiritDesktopWindowBodyProps = {
  windowRootElement: HTMLDivElement | null;
  setWindowRootElement: (element: HTMLDivElement | null) => void;
  conversationToolsRowRef: (element: HTMLDivElement | null) => (() => void) | undefined;
  className?: string;
  viewportClassName?: string;
  useTranslucency: boolean;
  heroBaseTone: boolean;
  nestedPreview: boolean;
  contentBaseToneClassName: string;
  activeSurface: SurfaceMode;
  lastNonSettingsSurface: NonSettingsSurface;
  setActiveSurface: (surface: SurfaceMode) => void;
  setLastNonSettingsSurface: (surface: NonSettingsSurface) => void;
  workspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
  sessions: SessionListItem[];
  activeSessionPath: string | null;
  setActiveSessionPath: (path: string) => void;
  settingsTab: SettingsSidebarTab;
  setSettingsTab: (tab: SettingsSidebarTab) => void;
  workspaceToolsOpen: boolean;
  setWorkspaceToolsOpen: Dispatch<SetStateAction<boolean>>;
  workspaceToolsWidthPx: number;
  setWorkspaceToolsWidthPx: Dispatch<SetStateAction<number>>;
  handleNewThread: () => void;
  handleSelectWorkspace: (path: string) => void;
  handleSelectNoWorkspace: () => void;
  handleAddWorkspace: () => void;
  activeSessionTitle: string | null;
  availableWorkspaces: AvailableWorkspace[];
  models: ModelPickerModelProfile[];
  activeModel: string;
  setActiveModel: (model: string) => void;
  onModelEffortSelect: (ref: ModelRef, effort: ModelEffortSelection) => void;
  planMode: boolean;
  setPlanMode: (plan: boolean) => void;
  demoVariant: DemoVariant;
  demoPlaybackActive: boolean;
  demoStaticSnapshot?: "defaultEnd";
  planSnapshot: PlanSnapshot;
  planRevealNonce: number;
  planPreviewContent: string;
  setPlanSnapshot: Dispatch<SetStateAction<PlanSnapshot>>;
  setPlanRevealNonce: Dispatch<SetStateAction<number>>;
  setPlanPreviewContent: Dispatch<SetStateAction<string>>;
  designModeDemoState: DesignModeDemoState;
  setDesignModeDemoState: Dispatch<SetStateAction<DesignModeDemoState>>;
  designModeUserInteractRef: React.MutableRefObject<(() => void) | null>;
  listExplorerChildren: (relativePath: string) => Promise<WorkspaceExplorerListResult>;
  currentBranch: string;
  messages: Messages;
};

function SpiritDesktopWindowBody({
  windowRootElement,
  setWindowRootElement,
  conversationToolsRowRef,
  className,
  viewportClassName,
  useTranslucency,
  heroBaseTone,
  nestedPreview,
  contentBaseToneClassName,
  activeSurface,
  lastNonSettingsSurface,
  setActiveSurface,
  setLastNonSettingsSurface,
  workspaceRoot,
  workspaceBinding,
  sessions,
  activeSessionPath,
  setActiveSessionPath,
  settingsTab,
  setSettingsTab,
  workspaceToolsOpen,
  setWorkspaceToolsOpen,
  workspaceToolsWidthPx,
  setWorkspaceToolsWidthPx,
  handleNewThread,
  handleSelectWorkspace,
  handleSelectNoWorkspace,
  handleAddWorkspace,
  activeSessionTitle,
  availableWorkspaces,
  models,
  activeModel,
  setActiveModel,
  onModelEffortSelect,
  planMode,
  setPlanMode,
  demoVariant,
  demoPlaybackActive,
  demoStaticSnapshot,
  planSnapshot,
  planRevealNonce,
  planPreviewContent,
  setPlanSnapshot,
  setPlanRevealNonce,
  setPlanPreviewContent,
  designModeDemoState,
  setDesignModeDemoState,
  designModeUserInteractRef,
  listExplorerChildren,
  currentBranch,
  messages,
}: SpiritDesktopWindowBodyProps) {
  const { t } = useTranslation();
  const {
    open: threadSidebarOpen,
    widthPx: threadSidebarWidthPx,
    toggle: toggleThreadSidebar,
    openSidebar,
  } = useThreadSidebarChrome();
  const [threadSidebarResizing, setThreadSidebarResizing] = useState(false);
  const threadSidebarPanelId = useId();
  const workspaceToolsPanelId = useId();
  const sidebarToggleLabel = threadSidebarOpen ? t("app.hideSidebar") : t("app.showSidebar");

  return (
    <div
      ref={setWindowRootElement}
      data-spirit-preview-shell="darwin"
      data-spirit-content-translucency={useTranslucency ? "true" : "false"}
      data-thread-sidebar-resizing={threadSidebarResizing ? "true" : undefined}
      {...(nestedPreview ? { "data-nested-preview": true } : {})}
      style={{ "--spirit-thread-sidebar-width": `${threadSidebarWidthPx}px` } as CSSProperties}
      className={cn(
        "relative isolate overflow-hidden rounded-[10px] border border-border shadow-[0_24px_64px_-16px_rgba(0,0,0,0.18)] ring-0 dark:border-white/12 dark:shadow-[0_34px_96px_rgba(0,0,0,0.54)] dark:ring-1 dark:ring-black/35",
        heroBaseTone ? "h-full w-full" : "w-[min(94vw,70rem)]",
        useTranslucency
          ? "bg-transparent"
          : heroBaseTone
            ? "bg-chrome-background dark:bg-[#000000]"
            : "bg-chrome-background dark:bg-[#0a0a0a]",
        className,
      )}
    >
      <div
        className={cn(
          "relative flex flex-col text-foreground",
          heroBaseTone
            ? cn("h-full min-h-0", viewportClassName)
            : cn("h-[min(81vh,42rem)] min-h-[33rem]", viewportClassName),
        )}
      >
        <DesktopMacTrafficLights />
        {useTranslucency ? (
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 end-0 z-20 h-px dark:bg-white/8"
            style={{
              insetInlineStart: threadSidebarOpen
                ? threadSidebarShellWidth(true, threadSidebarWidthPx)
                : 0,
            }}
          />
        ) : null}
        <div
          data-spirit-surface="app-body"
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          <div
            data-spirit-surface="main-frame"
            className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
          >
            <DarwinPinnedTopChrome
              threadSidebarOpen={threadSidebarOpen}
              sidebarToggle={
                <ThreadSidebarToggleButton
                  open={threadSidebarOpen}
                  onToggle={toggleThreadSidebar}
                  panelId={threadSidebarPanelId}
                  ariaLabel={sidebarToggleLabel}
                  tooltipContent={
                    <>
                      {sidebarToggleLabel} <ThreadSidebarShortcutKbd />
                    </>
                  }
                />
              }
              navControls={
                <HistoryNavigationButtons
                  canGoBack={false}
                  canGoForward={false}
                  backAriaLabel={t("app.goBack")}
                  forwardAriaLabel={t("app.goForward")}
                  backTooltipContent={
                    <>
                      {t("app.goBack")} <HistoryBackShortcutKbd />
                    </>
                  }
                  forwardTooltipContent={
                    <>
                      {t("app.goForward")} <HistoryForwardShortcutKbd />
                    </>
                  }
                />
              }
            />
            <ThreadSidebarShell
              useTranslucency={useTranslucency}
              onResizingChange={setThreadSidebarResizing}
              minWidthPx={nestedPreview ? NESTED_THREAD_SIDEBAR_MIN_WIDTH_PX : undefined}
              maxWidthPx={nestedPreview ? NESTED_THREAD_SIDEBAR_MAX_WIDTH_PX : undefined}
            >
              <ThreadSidebar
                panelId={threadSidebarPanelId}
                narrow={false}
                mode={activeSurface === "settings" ? "settings" : "sessions"}
                sessions={sessions}
                activeFilePath={activeSessionPath}
                onNewThread={handleNewThread}
                onSelectSession={(path) => {
                  setActiveSessionPath(path);
                  setActiveSurface("conversation");
                  setLastNonSettingsSurface("conversation");
                }}
                onOpenMarketplace={() => {
                  openSidebar();
                  setLastNonSettingsSurface("marketplace");
                  setActiveSurface("marketplace");
                }}
                onOpenSettings={() => {
                  openSidebar();
                  if (activeSurface !== "settings") {
                    setLastNonSettingsSurface(
                      activeSurface === "marketplace" ? "marketplace" : "conversation",
                    );
                  }
                  setActiveSurface("settings");
                }}
                onBackToSessions={() => setActiveSurface(lastNonSettingsSurface)}
                marketplaceActive={activeSurface === "marketplace"}
                settingsTab={settingsTab}
                onSettingsTabChange={setSettingsTab}
                translucency={useTranslucency}
              />
            </ThreadSidebarShell>

            <div
              ref={conversationToolsRowRef}
              data-spirit-surface="conversation-tools-row"
              className={cn(
                "flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden",
                contentBaseToneClassName,
              )}
            >
              <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", contentBaseToneClassName)}>
                <DesktopLayoutChromeBar
                  useTranslucency={useTranslucency}
                  baseToneClassName={contentBaseToneClassName}
                  threadSidebarPanelId={threadSidebarPanelId}
                  workspaceToolsPanelId={workspaceToolsPanelId}
                  showWorkspaceToggle={activeSurface === "conversation"}
                  workspaceToolsOpen={workspaceToolsOpen}
                  onToggleWorkspaceTools={() => setWorkspaceToolsOpen((open) => !open)}
                  onNewThread={handleNewThread}
                  sessionTitle={activeSurface === "settings" ? null : activeSessionTitle}
                />

                {activeSurface === "conversation" ? (
                  <DesktopConversationPreview
                    workspaceRoot={workspaceRoot}
                    workspaceBinding={workspaceBinding}
                    availableWorkspaces={availableWorkspaces}
                    onSelectWorkspace={handleSelectWorkspace}
                    onSelectNoWorkspace={handleSelectNoWorkspace}
                    onAddWorkspace={handleAddWorkspace}
                    models={models}
                    catalogHints={MOCK_MODEL_CATALOG_HINTS}
                    activeModel={activeModel}
                    planMode={planMode}
                    demoVariant={demoVariant}
                    demoPlaybackActive={demoPlaybackActive}
                    demoStaticSnapshot={demoStaticSnapshot}
                    baseToneClassName={contentBaseToneClassName}
                    onModelSelect={setActiveModel}
                    onModelEffortSelect={onModelEffortSelect}
                    onPlanModeChange={setPlanMode}
                    {...(demoVariant === "agentPlan"
                      ? {
                          onPlanReveal: () => {
                            setPlanSnapshot((current) => ({ ...current, exists: true }));
                            setPlanRevealNonce((current) => current + 1);
                          },
                          onPlanContentUpdate: (content: string) => {
                            setPlanPreviewContent(content);
                            setPlanSnapshot((current) => ({ ...current, exists: true, content }));
                          },
                          onPlanReset: () => {
                            setPlanSnapshot((current) => ({
                              ...current,
                              exists: false,
                              content: "",
                            }));
                            setPlanPreviewContent("");
                            setPlanRevealNonce(0);
                          },
                          onWorkspaceToolsOpen: () => setWorkspaceToolsOpen(true),
                          onWorkspaceToolsClose: () => setWorkspaceToolsOpen(false),
                        }
                      : demoVariant === "designMode"
                        ? {
                            onDesignModeStateChange: (patch: Partial<DesignModeDemoState>) => {
                              setDesignModeDemoState((current) => ({ ...current, ...patch }));
                            },
                            onDesignModeReset: () => {
                              setDesignModeDemoState(INITIAL_DESIGN_MODE_DEMO_STATE);
                            },
                            onWorkspaceToolsOpen: () => setWorkspaceToolsOpen(true),
                            designModeUserInteractRef,
                          }
                        : {})}
                  />
                ) : activeSurface === "settings" ? (
                  settingsTab === "models" ? (
                    <div className={cn("relative min-h-0 flex-1", contentBaseToneClassName)}>
                      <ScrollArea
                        className={cn("h-full min-h-0", contentBaseToneClassName)}
                        type="hover"
                        scrollHideDelay={450}
                      >
                        <div className="flex min-h-full flex-col justify-center">
                          <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6">
                            <DesktopModelsPreview
                              dialogContainer={windowRootElement}
                              demoPlaybackActive={demoPlaybackActive}
                            />
                          </div>
                        </div>
                      </ScrollArea>
                    </div>
                  ) : (
                    <PreviewSurfacePlaceholder
                      icon={<Settings strokeWidth={1.75} />}
                      title={messages.desktop.window.settingsPlaceholderTitle}
                      baseToneClassName={contentBaseToneClassName}
                    />
                  )
                ) : (
                  <PreviewSurfacePlaceholder
                    icon={<Blocks strokeWidth={1.75} />}
                    title={messages.desktop.window.marketplacePlaceholderTitle}
                    baseToneClassName={contentBaseToneClassName}
                  />
                )}
              </div>

              {activeSurface === "conversation" ? (
                <div data-spirit-surface="workspace-dock" className="flex min-h-0">
                  <WorkspaceToolsDock
                    panelId={workspaceToolsPanelId}
                    workspaceRoot={workspaceRoot}
                    branch={currentBranch}
                    listExplorerChildren={listExplorerChildren}
                    baseToneClassName={contentBaseToneClassName}
                    useTranslucency={useTranslucency}
                    open={workspaceToolsOpen}
                    widthPx={workspaceToolsWidthPx}
                    onWidthPxChange={setWorkspaceToolsWidthPx}
                    plan={demoVariant === "agentPlan" ? planSnapshot : undefined}
                    planPreviewContent={planPreviewContent}
                    planRevealNonce={planRevealNonce}
                    hideFileTree={demoVariant === "agentPlan"}
                    dockMode={demoVariant === "designMode" ? "designMode" : "legacy"}
                    designModeState={demoVariant === "designMode" ? designModeDemoState : undefined}
                    onDesignModeStateChange={
                      demoVariant === "designMode"
                        ? (patch) => setDesignModeDemoState((current) => ({ ...current, ...patch }))
                        : undefined
                    }
                    onDesignModeUserInteract={
                      demoVariant === "designMode"
                        ? () => designModeUserInteractRef.current?.()
                        : undefined
                    }
                  />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
