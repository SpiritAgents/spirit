import {
  Component,
  createElement,
  lazy,
  useLayoutEffect,
  type ComponentProps,
  type ComponentType,
  type ErrorInfo,
  type LazyExoticComponent,
  type ReactNode,
} from "react";

import i18n from "@/lib/i18n";
import { Button } from "@spiritagent/ui/button";

export interface RetryableLazyHandle<TProps> {
  Component: ComponentType<TProps>;
  reset: () => void;
}

/**
 * Wraps `React.lazy` in a static module-level component so a rejected dynamic import
 * can be explicitly cleared on retry or error-boundary unmount without ever resetting
 * an in-flight or already-loaded chunk across healthy sibling instances.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createRetryableLazy<TComponent extends ComponentType<any>>(
  loader: () => Promise<{ default: TComponent }>,
): RetryableLazyHandle<ComponentProps<TComponent>> {
  let status: "idle" | "pending" | "loaded" | "rejected" = "idle";
  let currentLazy: LazyExoticComponent<TComponent> | null = null;

  const makeLazy = (): LazyExoticComponent<TComponent> => {
    status = "pending";
    return lazy(() =>
      loader().then(
        (mod) => {
          status = "loaded";
          return mod;
        },
        (error: unknown) => {
          status = "rejected";
          throw error;
        },
      ),
    );
  };

  function RetryableLazyComponent(props: ComponentProps<TComponent>) {
    currentLazy ??= makeLazy();
    return createElement(currentLazy, props);
  }

  return {
    Component: RetryableLazyComponent,
    reset() {
      if (status !== "rejected") {
        return;
      }
      currentLazy = null;
      status = "idle";
    },
  };
}

/**
 * Rendered as a sibling inside `<Suspense>` alongside a lazy component so parent
 * hooks (such as scroll-tail anchoring) observe actual post-unsuspend DOM commit
 * rather than pre-commit promise resolution.
 */
export function LazyMountSentinel({
  onMountChange,
}: {
  onMountChange: (mounted: boolean) => void;
}) {
  useLayoutEffect(() => {
    onMountChange(true);
    return () => {
      onMountChange(false);
    };
  }, [onMountChange]);
  return null;
}

export interface LazyChunkErrorBoundaryProps {
  children: ReactNode;
  resetChunk?: () => void;
  onRetry?: () => void;
  onErrorChange?: (hasError: boolean) => void;
  fallbackClassName?: string;
}

interface LazyChunkErrorBoundaryState {
  error: Error | null;
}

export class LazyChunkErrorBoundary extends Component<
  LazyChunkErrorBoundaryProps,
  LazyChunkErrorBoundaryState
> {
  state: LazyChunkErrorBoundaryState = { error: null };
  private retrying = false;

  static getDerivedStateFromError(error: Error): LazyChunkErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, _info: ErrorInfo): void {
    this.retrying = false;
    this.props.onErrorChange?.(true);
    console.error("[LazyChunkErrorBoundary] Failed to load chunk:", error);
  }

  componentWillUnmount(): void {
    if (this.state.error !== null && !this.retrying) {
      this.props.resetChunk?.();
      this.props.onErrorChange?.(false);
    }
  }

  private handleRetry = (): void => {
    this.retrying = true;
    this.props.resetChunk?.();
    this.props.onRetry?.();
    this.props.onErrorChange?.(false);
    this.setState({ error: null });
  };

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div
          role="alert"
          data-spirit-lazy-chunk-error="true"
          className={
            this.props.fallbackClassName ??
            "flex min-h-16 flex-col items-center justify-center gap-2 rounded-md border border-border/50 bg-muted/20 p-4 text-center text-xs text-muted-foreground"
          }
        >
          <p className="max-w-sm break-words">{this.state.error.message}</p>
          <Button type="button" variant="outline" size="sm" onClick={this.handleRetry}>
            {i18n.t("common.retry")}
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}
