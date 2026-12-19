import { parseHTML } from "linkedom";
import type {
  PluginAction, PluginActionPlacement, PluginFrontendContext, PluginRegisteredSidePanel,
  PluginSelectionAction, PluginSurfaceTarget, PluginView,
} from "learnharness-plugin-api";
import { createHostUiDouble, type HostUiDouble } from "./host-double.ts";

type EventConstructor = new (type: string, init?: { bubbles?: boolean; cancelable?: boolean }) => Event;

export interface FrontendDouble {
  readonly document: Document;
  readonly Event: EventConstructor;
  readonly ctx: PluginFrontendContext;
  readonly ui: HostUiDouble;
  readonly views: Map<string, PluginView>;
  readonly panels: Map<string, PluginRegisteredSidePanel>;
  readonly actions: Map<string, PluginAction>;
  readonly selectionActions: Map<string, PluginSelectionAction>;
  readonly placements: PluginActionPlacement[];
  readonly opens: { id: string; target?: PluginSurfaceTarget }[];
  readonly openedViews: string[];
  readonly openedSessions: string[];
  readonly calls: { operation: string; input: unknown }[];
  readonly registrations: string[];
  readonly disposed: string[];
  resyncSubscriptions(): number;
  appEventSubscriptions(): number;
  resyncUnsubscribed(): number;
  appEventUnsubscribed(): number;
  resync(): void;
  emitEvent(event: { type: string; [key: string]: unknown }): void;
  setCall(handler: (operation: string, input: unknown) => unknown | Promise<unknown>): void;
  cleanupCount(): number;
}

export function createFrontendDouble(): FrontendDouble {
  const parsed = parseHTML("<main></main><div id=\"second\"></div>");
  const document = parsed.document as unknown as Document;
  const Event = parsed.Event as unknown as EventConstructor;
  let callHandler: (operation: string, input: unknown) => unknown | Promise<unknown> = () => {
    throw new Error("Unexpected plugin backend call");
  };
  const views = new Map<string, PluginView>();
  const panels = new Map<string, PluginRegisteredSidePanel>();
  const actions = new Map<string, PluginAction>();
  const selectionActions = new Map<string, PluginSelectionAction>();
  const placements: PluginActionPlacement[] = [];
  const opens: { id: string; target?: PluginSurfaceTarget }[] = [];
  const openedViews: string[] = [];
  const openedSessions: string[] = [];
  const calls: { operation: string; input: unknown }[] = [];
  const registrations: string[] = [];
  const disposed: string[] = [];
  const resyncListeners = new Set<() => void>();
  const appEventListeners = new Set<(event: { type: string; [key: string]: unknown }) => void>();
  let resyncUnsubscribed = 0;
  let appEventUnsubscribed = 0;
  let cleanups = 0;
  const signal = new AbortController();
  const host = createHostUiDouble(document);
  const unregister = (id: string) => () => { disposed.push(id); };
  const ctx = {
    signal: signal.signal,
    manifest: { apiVersion: 1, id: "learnharness-ultrathinking", name: "Ultrathinking", version: "0.1.0", minAppVersion: "0.9.0" },
    cleanup(fn: () => void | Promise<void>) { cleanups += 1; signal.signal.addEventListener("abort", () => { void fn(); }, { once: true }); },
    registerView(view: PluginView) {
      views.set(view.id, view);
      registrations.push(view.id);
      return unregister(view.id);
    },
    registerSidePanel(panel: PluginRegisteredSidePanel) {
      panels.set(panel.id, panel);
      registrations.push(panel.id);
      return {
        open(target?: PluginSurfaceTarget) {
          opens.push(target === undefined ? { id: panel.id } : { id: panel.id, target });
          return { dispose() {} };
        },
        dispose() { disposed.push(panel.id); },
      };
    },
    registerAction(action: PluginAction) {
      actions.set(action.id, action);
      registrations.push(action.id);
      return unregister(action.id);
    },
    placeAction(placement: PluginActionPlacement) {
      placements.push(placement);
      registrations.push(placement.id);
      return unregister(placement.id);
    },
    registerSelectionAction(action: PluginSelectionAction) {
      selectionActions.set(action.id, action);
      registrations.push(action.id);
      return unregister(action.id);
    },
    refreshActions() {},
    onResync(listener: () => void) {
      resyncListeners.add(listener);
      return () => {
        if (resyncListeners.delete(listener)) resyncUnsubscribed += 1;
      };
    },
    onAppEvent(listener: (event: { type: string; [key: string]: unknown }) => void) {
      appEventListeners.add(listener);
      return () => {
        if (appEventListeners.delete(listener)) appEventUnsubscribed += 1;
      };
    },
    app: {
      pathname: () => "/",
      openSession: (id: string) => { openedSessions.push(id); },
      openHome: () => {},
      openView: (id: string) => { openedViews.push(id); },
      openSettings: () => {},
    },
    ui: host.ui,
    call(operation: string, input?: unknown) {
      calls.push({ operation, input });
      return Promise.resolve(callHandler(operation, input));
    },
  } as unknown as PluginFrontendContext;
  return {
    document, Event, ctx, ui: host,
    views, panels, actions, selectionActions, placements, opens, openedViews, openedSessions, calls,
    registrations, disposed,
    resyncSubscriptions: () => resyncListeners.size,
    appEventSubscriptions: () => appEventListeners.size,
    resyncUnsubscribed: () => resyncUnsubscribed,
    appEventUnsubscribed: () => appEventUnsubscribed,
    resync() { for (const listener of [...resyncListeners]) listener(); },
    emitEvent(event) { for (const listener of [...appEventListeners]) listener(event); },
    setCall(handler) { callHandler = handler; },
    cleanupCount: () => cleanups,
  };
}

export function surfaceTarget(): PluginSurfaceTarget {
  return {} as PluginSurfaceTarget;
}
