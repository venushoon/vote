// 투표 데이터 구조와 저장 함수
//
// polls/{pid}         방 설정과 보기 (공개 읽기, 방 주인만 쓰기)
// rosters/{pid}/{key} 학급 명단 (방 주인만 목록 읽기)
// voters/{pid}/{key}  누가 투표했는지 (방 주인만 읽기). 익명 투표면 표(bid)와 연결하지 않는다.
// ballots/{pid}/{bid} 무엇을 골랐는지. 이름이 들어가지 않는다.
// counts/{pid}        투표한 사람 수
// tx/{pid}            직전 투표의 표-투표자 짝. 규칙이 1인 1표를 확인할 때만 쓰며 아무도 읽을 수 없다.
import { get, increment, ref, serverTimestamp, set, update } from "firebase/database";
import { db } from "./firebase";

/** announced: 선생님이 "결과 발표"에서 개표를 마친 뒤 공개 */
export type Visibility = "always" | "hidden" | "deadline" | "announced";
export type AuthMode = "open" | "roster";
export type VoteLimit = 1 | 2;
export type Option = { id: string; label: string; votes: number };
export type RawBallot = { a: string; b?: string };
export type Voter = { at: number; name?: string; bid?: string };
export type Roster = Record<string, { name: string; order: number }>;

export type Poll = {
  ownerUid: string;
  title: string;
  desc?: string;
  voteLimit?: VoteLimit;
  options?: Record<string, { label: string; order: number }>;
  anonymous?: boolean;
  visibilityMode?: Visibility;
  authMode?: AuthMode;
  deadlineAt?: number | null;
  expectedVoters?: number;
  manualClosed?: boolean;
  announced?: boolean;
  createdAt: number;
  updatedAt?: number;
};

export const DEFAULT_DESC = "설명을 입력하세요. 예) 체험학습 장소를 골라요!";
export const NAME_MAX = 40;

export const uuid = (): string => {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  const b = window.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};

export const newPid = (): string =>
  Array.from(window.crypto.getRandomValues(new Uint8Array(8)), (x) => (x % 36).toString(36)).join("");

export const cleanName = (s: string): string => s.normalize("NFC").trim().slice(0, NAME_MAX).trim();

/** DB 키에 쓸 수 없는 문자(. # $ / [ ])가 든 이름도 안전한 키로 바꾼다. */
const encodeKey = (s: string): string => encodeURIComponent(s).replace(/\./g, "%2E");
export const nameKey = (name: string): string => `n_${encodeKey(cleanName(name))}`;

export const defaultPoll = (ownerUid: string): Poll => ({
  ownerUid,
  title: "새로운 결정 투표",
  desc: DEFAULT_DESC,
  voteLimit: 1,
  options: {
    [uuid()]: { label: "보기 1", order: 0 },
    [uuid()]: { label: "보기 2", order: 1 },
  },
  anonymous: false,
  visibilityMode: "announced",
  authMode: "open",
  expectedVoters: 0,
  manualClosed: false,
  createdAt: Date.now(),
  updatedAt: Date.now(),
});

/* ---------- 계산 ---------- */
export const deadlinePassed = (p: Poll, now: number): boolean =>
  p.visibilityMode === "deadline" && typeof p.deadlineAt === "number" && now >= p.deadlineAt;

export const isPollClosed = (p: Poll, count: number, now: number): boolean =>
  !!p.manualClosed || deadlinePassed(p, now) || ((p.expectedVoters ?? 0) > 0 && count >= (p.expectedVoters ?? 0));

export const isResultOpen = (p: Poll, count: number, now: number): boolean => {
  const mode = p.visibilityMode ?? "always";
  if (mode === "always") return true;
  return (mode === "deadline" || (mode === "announced" && !!p.announced)) && isPollClosed(p, count, now);
};

export const choicesOf = (b?: RawBallot): string[] => (b ? [b.a, b.b].filter((x): x is string => !!x) : []);

export const tally = (p: Poll | null, ballots: Record<string, RawBallot>): Option[] => {
  const votes: Record<string, number> = {};
  Object.values(ballots).forEach((b) => choicesOf(b).forEach((id) => (votes[id] = (votes[id] ?? 0) + 1)));
  return Object.entries(p?.options ?? {})
    .sort(([, x], [, y]) => x.order - y.order)
    .map(([id, o]) => ({ id, label: o.label, votes: votes[id] ?? 0 }));
};

export const rosterNames = (r: Roster): string[] =>
  Object.values(r).sort((x, y) => x.order - y.order).map((x) => x.name);

/* ---------- 교사용 저장 ---------- */
const votesCleared = (pid: string) => ({
  [`voters/${pid}`]: null, [`ballots/${pid}`]: null, [`counts/${pid}`]: null, [`tx/${pid}`]: null,
});

export async function createPoll(ownerUid: string): Promise<string> {
  const pid = newPid();
  await set(ref(db, `polls/${pid}`), defaultPoll(ownerUid));
  return pid;
}

export const patchPoll = (pid: string, fields: Partial<Record<keyof Poll, unknown>> | Record<string, unknown>) =>
  update(ref(db, `polls/${pid}`), { ...fields, updatedAt: Date.now() });

export const deletePollData = (pid: string) =>
  update(ref(db), { ...votesCleared(pid), [`rosters/${pid}`]: null, [`polls/${pid}`]: null });

export const resetPoll = (pid: string, ownerUid: string) =>
  update(ref(db), { ...votesCleared(pid), [`rosters/${pid}`]: null, [`polls/${pid}`]: defaultPoll(ownerUid) });

export const clearVotes = (pid: string) => update(ref(db), { ...votesCleared(pid), [`polls/${pid}/announced`]: null });

export const removeVoterData = (pid: string, key: string, bid: string) =>
  update(ref(db), {
    [`voters/${pid}/${key}`]: null, [`ballots/${pid}/${bid}`]: null, [`counts/${pid}`]: increment(-1),
  });

/** 명단을 저장하고, 같은 이름이 두 번 이상 있으면 그 이름들을 돌려준다. */
export async function saveRoster(pid: string, names: string[]): Promise<string[]> {
  const { roster, duplicates } = buildRoster(names);
  await set(ref(db, `rosters/${pid}`), roster);
  return duplicates;
}

function buildRoster(names: string[]) {
  const roster: Roster = {};
  const duplicates = new Set<string>();
  names.map(cleanName).filter(Boolean).forEach((name, order) => {
    const key = nameKey(name);
    if (roster[key]) duplicates.add(name);
    else roster[key] = { name, order };
  });
  return { roster, duplicates: [...duplicates] };
}

/* ---------- 학생 투표 ---------- */
export type VoteResult = "ok" | "not-in-roster" | "already" | "rejected";

const isDenied = (e: unknown) => /permission[_ ]denied/i.test(`${(e as any)?.code} ${(e as any)?.message}`);

export async function castVote(pid: string, poll: Poll, uid: string, rawName: string, ids: string[]): Promise<{ result: VoteResult; key: string }> {
  const name = cleanName(rawName);
  const roster = poll.authMode === "roster";
  const key = !roster && poll.anonymous ? `u_${uid}` : nameKey(name);
  const hasVoted = async () => (await get(ref(db, `voters/${pid}/${key}/at`))).exists();

  if (roster && !(await get(ref(db, `rosters/${pid}/${key}`))).exists()) return { result: "not-in-roster", key };
  if (await hasVoted()) return { result: "already", key };

  const bid = uuid();
  const ballot: RawBallot = ids[1] ? { a: ids[0], b: ids[1] } : { a: ids[0] };
  const voter: Record<string, unknown> = { at: serverTimestamp() };
  if (roster || !poll.anonymous) voter.name = name;
  if (!poll.anonymous) voter.bid = bid;
  try {
    await update(ref(db), {
      [`tx/${pid}`]: { bid, key },
      [`ballots/${pid}/${bid}`]: ballot,
      [`voters/${pid}/${key}`]: voter,
      [`counts/${pid}`]: increment(1),
    });
    return { result: "ok", key };
  } catch (e) {
    if (!isDenied(e)) throw e;
    return { result: (await hasVoted()) ? "already" : "rejected", key };
  }
}

/* ---------- 파일 저장 / 불러오기 ---------- */
export function exportPoll(
  pid: string, poll: Poll, roster: Roster, voters: Record<string, Voter>, ballots: Record<string, RawBallot>
) {
  const { ownerUid: _owner, options: _options, ...config } = poll;
  return {
    version: 2, pollId: pid, ...config,
    options: tally(poll, ballots),
    voterList: rosterNames(roster),
    voters: Object.entries(voters).map(([key, v]) => ({
      key, at: v.at, name: v.name ?? null, ids: v.bid ? choicesOf(ballots[v.bid]) : null,
    })),
    // 익명 투표는 누가 골랐는지 알 수 없으므로 표만 따로 담는다.
    anonymousBallots: poll.anonymous ? Object.values(ballots).map(choicesOf) : [],
  };
}

const obj = (x: unknown): Record<string, any> => (x && typeof x === "object" ? (x as any) : {});

/** 새 형식과 예전 형식(보기 배열 + ballots) JSON을 모두 현재 방에 복원한다. */
export async function importPoll(pid: string, current: Poll, data: any): Promise<void> {
  if (!data || typeof data !== "object" || !Array.isArray(data.options)) throw new Error("형식이 다른 파일");
  const text = (v: unknown, fallback: string, max: number) => (typeof v === "string" ? v : fallback).slice(0, max);
  const anonymous = !!data.anonymous;
  const authMode: AuthMode = data.authMode === "roster" ? "roster" : "open";

  const options: NonNullable<Poll["options"]> = {};
  data.options.forEach((o: any, order: number) => {
    const id = /^[\w-]{1,80}$/.test(String(o?.id)) ? String(o.id) : uuid();
    options[id] = { label: text(o?.label, `보기 ${order + 1}`, 200), order };
  });

  const ballots: Record<string, RawBallot> = {};
  const voters: Record<string, Voter> = {};
  const addBallot = (ids: unknown): string | undefined => {
    const [a, b] = (Array.isArray(ids) ? ids : []).map(String);
    if (!a) return undefined;
    const bid = uuid();
    ballots[bid] = b ? { a, b } : { a };
    return bid;
  };
  const addVoter = (key: string, at: unknown, name: string, bid?: string) => {
    const v: Voter = { at: Number(at) || Date.now() };
    if (name) v.name = name;
    if (bid && !anonymous) v.bid = bid;
    voters[key] = v;
  };

  const isV2 = data.version === 2;
  const entries: Array<{ key: string; at: unknown; name: string; ids: unknown }> = isV2
    ? (Array.isArray(data.voters) ? data.voters : []).map((v: any) => ({ key: String(v.key), at: v.at, name: v.name ?? "", ids: v.ids }))
    : Object.entries(obj(data.ballots)).map(([key, b]: [string, any]) => ({
        key, at: b?.at, name: b?.originalName || b?.name || "", ids: b?.ids,
      }));
  entries.forEach((e) => {
    const name = anonymous && authMode === "open" ? "" : cleanName(String(e.name));
    const key = name ? nameKey(name) : isV2 && /^[nu]_[^/.#$[\]]+$/.test(e.key) ? e.key : `u_${encodeKey(e.key)}`;
    if (voters[key]) return;
    addVoter(key, e.at, name, isV2 && anonymous ? undefined : addBallot(e.ids));
  });
  if (isV2 && anonymous && Array.isArray(data.anonymousBallots)) data.anonymousBallots.forEach(addBallot);

  const poll: Poll = {
    ownerUid: current.ownerUid,
    title: text(data.title, current.title, 200),
    desc: text(data.desc, "", 2000),
    voteLimit: data.voteLimit === 2 ? 2 : 1,
    options, anonymous, authMode,
    visibilityMode: ["always", "hidden", "deadline", "announced"].includes(data.visibilityMode) ? data.visibilityMode : "always",
    deadlineAt: Number(data.deadlineAt) || null,
    expectedVoters: Math.max(0, Number(data.expectedVoters) || 0),
    manualClosed: !!data.manualClosed,
    announced: !!data.announced,
    createdAt: current.createdAt,
    updatedAt: Date.now(),
  };
  await update(ref(db), {
    [`polls/${pid}`]: poll,
    [`rosters/${pid}`]: buildRoster((Array.isArray(data.voterList) ? data.voterList : []).map(String)).roster,
    [`voters/${pid}`]: voters,
    [`ballots/${pid}`]: ballots,
    [`counts/${pid}`]: Object.keys(voters).length,
    [`tx/${pid}`]: null,
  });
}
