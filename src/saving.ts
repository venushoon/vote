// 저장 상태. 입력 중인 칸(dirty)과 서버로 보내는 중인 저장(inflight)을 모아
// "저장" 버튼과 상태 문구가 실제 상황을 그대로 보여 주게 한다.
import { useSyncExternalStore } from "react";

export type SaveState = { status: "saved" | "dirty" | "saving" | "failed"; savedAt: number | null };

const dirty = new Set<() => void>();
const inflight = new Set<Promise<unknown>>();
const listeners = new Set<() => void>();
let failed = false;
let scope = 0;
let savedAt: number | null = null;
let snapshot: SaveState = { status: "saved", savedAt: null };

function refresh() {
  const status = inflight.size ? "saving" : dirty.size ? "dirty" : failed ? "failed" : "saved";
  if (status === snapshot.status && savedAt === snapshot.savedAt) return;
  snapshot = { status, savedAt };
  listeners.forEach((l) => l());
}

export const markDirty = (flush: () => void) => { dirty.add(flush); refresh(); };
export const clearDirty = (flush: () => void) => { dirty.delete(flush); refresh(); };

/** 다른 투표를 열 때 부른다. 이전 투표의 저장 시각이나 실패가 새 투표에 보이지 않게 한다. */
export function resetSaveState() {
  scope++;
  failed = false;
  savedAt = null;
  refresh();
}

/** 저장 요청을 지켜보다가 서버가 받아 준 때에만 저장됨으로 바꾼다. */
export function track<T>(work: Promise<T>): Promise<T> {
  const started = scope;
  failed = false;
  inflight.add(work);
  refresh();
  work.then(
    () => { if (started === scope) savedAt = Date.now(); },
    () => { if (started === scope) failed = true; }
  ).finally(() => { inflight.delete(work); refresh(); });
  return work;
}

/** 입력 중인 내용을 모두 보내고 끝날 때까지 기다린다. 성공하면 true. */
export async function saveNow(): Promise<boolean> {
  [...dirty].forEach((flush) => flush());
  const results = await Promise.allSettled([...inflight]);
  return results.every((r) => r.status === "fulfilled") && !failed;
}

export const hasUnsaved = () => dirty.size > 0 || inflight.size > 0;

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useSaveState = (): SaveState => useSyncExternalStore(subscribe, () => snapshot);
