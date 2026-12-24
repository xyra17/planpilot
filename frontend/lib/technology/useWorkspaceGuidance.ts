"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useAuth } from "@/components/technology/AuthProvider";
import { BUILTIN_GUIDANCE, type WorkspaceGuidance } from "@/lib/technology/workspaceGuidance";
import { scopedStorageKey } from "@/lib/technology/scopedStorage";

const EVENT = "planpilot:role-guidance";
const FALLBACK = "";

function subscribe(listener: () => void) {
  window.addEventListener(EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

type GuidanceState = { active: string; custom: Record<string, WorkspaceGuidance> };
const defaultState: GuidanceState = { active: "general", custom: {} };

export function useWorkspaceGuidanceForScope(userId?: string, loading = false) {
  const key = scopedStorageKey("role-guidance:v1", userId);
  const snapshot = useCallback(
    () => loading ? FALLBACK : window.localStorage.getItem(key) ?? FALLBACK,
    [key, loading],
  );
  const serialized = useSyncExternalStore(subscribe, snapshot, () => FALLBACK);
  const state = useMemo(() => {
    try {
      return serialized ? JSON.parse(serialized) as GuidanceState : defaultState;
    } catch {
      return defaultState;
    }
  }, [serialized]);
  const profiles = useMemo(() => ({ ...BUILTIN_GUIDANCE, ...state.custom } as Record<string, WorkspaceGuidance>), [state.custom]);
  const active = Object.hasOwn(profiles, state.active) ? state.active : "general";

  function save(next: GuidanceState) {
    window.localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new Event(EVENT));
  }

  function add(guidance: WorkspaceGuidance) {
    const id = Object.entries(state.custom).find(([, profile]) => profile.name === guidance.name)?.[0] ?? crypto.randomUUID();
    save({ active: id, custom: { ...state.custom, [id]: guidance } });
  }

  return { active, profiles, guidance: profiles[active], add, select: (id: string) => save({ ...state, active: id }) };
}

export function useWorkspaceGuidance() {
  const { user, status } = useAuth();
  return useWorkspaceGuidanceForScope(user?.id, status === "loading");
}
