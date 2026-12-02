// The run page's conversation pane: BB's own ThreadChat for the selected
// agent. Loading a thread's history is the slowest thing on a run page, so
// the pane never holds up the timeline:
// - it mounts only after the run page's first paint;
// - it mounts only while the pane is on screen (on a narrow panel, only on
//   the Conversation tab), and unmounts when it leaves;
// - it holds one conversation at a time: choosing another agent replaces it;
// - a failure or a suspended load stays inside the pane.
// No JSX here, so node:test can test the rules and the boundary directly.
import { Component, useEffect, useReducer, type ReactNode, type RefObject } from "react";

export type PaneState = { painted: boolean; onScreen: boolean };
export type PaneEvent = { type: "painted" } | { type: "on-screen"; onScreen: boolean };

export const PANE_START: PaneState = { painted: false, onScreen: false };

export function paneReducer(state: PaneState, event: PaneEvent): PaneState {
  switch (event.type) {
    case "painted":
      return state.painted ? state : { ...state, painted: true };
    case "on-screen":
      return state.onScreen === event.onScreen ? state : { ...state, onScreen: event.onScreen };
  }
}

/** The one thread whose conversation is mounted, or null before the first paint or while off screen. */
export function mountedThread(state: PaneState, selected: string): string | null {
  return state.painted && state.onScreen ? selected : null;
}

/** The pane's rules, wired to the browser's first paint and to whether `pane` is on screen. */
export function useConversationMount(selected: string, pane: RefObject<HTMLElement | null>): string | null {
  const [state, dispatch] = useReducer(paneReducer, PANE_START);
  useEffect(() => {
    // A frame callback runs before the next paint; the timeout queued from it runs after that paint.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => dispatch({ type: "painted" }), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    const element = pane.current;
    if (element === null) return;
    // A hidden pane (display: none, such as the wide layout on a narrow panel) never intersects.
    const observer = new IntersectionObserver((entries) => {
      dispatch({ type: "on-screen", onScreen: entries.some((entry) => entry.isIntersecting) });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [pane]);
  return mountedThread(state, selected);
}

type BoundaryProps = {
  children: ReactNode;
  /** What the pane shows instead of a conversation that failed; `retry` mounts it again. */
  fallback: (error: Error, retry: () => void) => ReactNode;
};
type BoundaryState = { error: Error | null };

/**
 * Keeps a conversation's failure inside its pane, so the timeline beside it
 * never blanks. Key it by thread, so another agent starts clean.
 */
export class ConversationBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  retry = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    return this.state.error === null ? this.props.children : this.props.fallback(this.state.error, this.retry);
  }
}
