import { Component, useSyncExternalStore, type ReactNode } from "react";
import { useLocation } from "react-router";
import { keptOld, keptVersion, subscribe } from "./store";

type Props = { children: ReactNode; old: boolean; resetKey: string };
type State = { error: unknown; resetKey: string };

/** The old-answers boundary itself: anything else it catches goes on to the page's own boundary. */
class Boundary extends Component<Props, State> {
  state: State = { error: undefined, resetKey: this.props.resetKey };
  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error("failed") };
  }
  // Tried again once what's kept changes (asked afresh, say) or the person moves on.
  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey === state.resetKey ? null : { error: undefined, resetKey: props.resetKey };
  }
  render() {
    if (this.state.error === undefined) return this.props.children;
    if (!this.props.old) throw this.state.error;
    return (
      <div role="alert" className="mx-auto max-w-md px-4 py-8 text-center">
        <p className="text-parchment">This copy was kept by an older version of Horatio. Connect once to bring it up to date.</p>
      </div>
    );
  }
}

/**
 * Round the screens that work offline (the Characters page, the sheet, the Play View and
 * its reference, #1462). Answers kept by an older version of the app are put back, and
 * one may lack a field added since: a screen that breaks on them says so, rather than
 * failing, until they are asked afresh. Any other failure is the page's as ever.
 */
export function OldKeptBoundary({ children }: { children: ReactNode }) {
  const version = useSyncExternalStore(subscribe, keptVersion);
  const { pathname } = useLocation();
  return (
    <Boundary old={keptOld()} resetKey={`${version}:${pathname}`}>
      {children}
    </Boundary>
  );
}
