import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { isChunkLoadError } from './chunk-load-error';
import { ErrorScreen, OfflineScreen, SystemButton } from './SystemScreen';

type Props = {
  readonly children: ReactNode;
  /** Changing this clears a caught error, so leaving the broken page recovers the app. */
  readonly resetKey?: string;
};
type State = { readonly caught: boolean; readonly error: unknown };

function reloadApp() {
  window.location.reload();
}

/**
 * Last line of defence: an unexpected rendering failure shows a LUNA-branded recovery screen instead of a
 * blank page.
 *
 * It never prints the error to the person (messages can contain internal detail), never signs anyone out
 * and never touches saved work: it only offers actions that are safe. It does not depend on the router or
 * on the access context, so it still works when those are the thing that failed.
 */
export class AppErrorBoundary extends Component<Props, State> {
  override state: State = { caught: false, error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { caught: true, error };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    // Diagnostics for support only: the browser console, never the screen.
    console.error('LUNA caught an unexpected error', error, info.componentStack);
  }

  override componentDidUpdate(previous: Props) {
    if (this.state.caught && previous.resetKey !== this.props.resetKey) {
      this.setState({ caught: false, error: null });
    }
  }

  private retry = () => this.setState({ caught: false, error: null });

  override render() {
    if (!this.state.caught) return this.props.children;

    if (isChunkLoadError(this.state.error)) {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const actions = <SystemButton onClick={reloadApp}>Reload LUNA</SystemButton>;
      return offline ? (
        <OfflineScreen
          actions={actions}
          message="This page was not saved for offline use. Connect to the internet, then reload."
          title="You are offline"
        />
      ) : (
        <ErrorScreen
          actions={actions}
          message="This page did not finish loading. Check your connection, then reload. Anything you already saved is kept."
          title="LUNA could not load this page"
        />
      );
    }

    return (
      <ErrorScreen
        actions={
          <>
            <SystemButton onClick={this.retry}>Try again</SystemButton>
            <SystemButton onClick={reloadApp} quiet>
              Reload LUNA
            </SystemButton>
          </>
        }
        message="LUNA ran into an unexpected problem. Anything you already saved is kept."
        title="Something went wrong"
      />
    );
  }
}

/** The boundary used by the app: leaving the failed page (a route change) clears the error. */
export function RoutedErrorBoundary({ children }: { readonly children: ReactNode }) {
  const { pathname } = useLocation();
  return <AppErrorBoundary resetKey={pathname}>{children}</AppErrorBoundary>;
}
