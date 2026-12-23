import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid,
  ResponsiveContainer, LabelList, Cell,
} from "recharts";
import QRCode from "react-qr-code";
import { equalTo, onValue, orderByChild, query, ref } from "firebase/database";
import type { User } from "firebase/auth";
import { db, isTeacher, signInStudent, signInTeacher, signOutTeacher, watchUser } from "./firebase";
import {
  castVote, choicesOf, clearVotes, createPoll, deadlinePassed, deletePollData, DEFAULT_DESC, exportPoll,
  importPoll, isPollClosed, isResultOpen, NAME_MAX, patchPoll, removeVoterData, resetPoll, rosterNames,
  saveRoster, tally, uuid,
} from "./store";
import type { AuthMode, Option, Poll, RawBallot, Roster, Visibility, Voter, VoteLimit } from "./store";

/* ========= Types & utils ========= */
type GraphDatum = { name: string; votes: number; _i: number };
type VoterRow = { key: string; name: string; at: number; bid?: string; choices: string[] };

const LS_PID_KEY = "vote_last_pid";

const getView = (): "admin" | "student" =>
  location.hash === "#student" ? "student" : "admin";

const getPidFromURL = (): string => {
  const pid = new URL(location.href).searchParams.get("pid") || "";
  return /^[a-z0-9]{4,20}$/.test(pid) ? pid : "";
};

/** datetime-local 입력칸에 넣을 현지 시각 */
const toLocalInput = (t: number | null): string => {
  if (!t) return "";
  const d = new Date(t);
  return new Date(t - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/**
 * 입력 중에는 서버 값이 들어와도 글자가 바뀌지 않게 하고,
 * 잠시 멈추거나(delay) 칸을 벗어나면 저장한다. delay가 없으면 벗어날 때만 저장한다.
 */
function useDraft(value: string, commit: (v: string) => void, delay?: number) {
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const run = pending.current;
    pending.current = null;
    run?.();
  }, []);
  useEffect(() => flush, [flush]);
  return {
    value: draft ?? value,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const v = e.target.value;
      setDraft(v);
      pending.current = () => commit(v);
      clearTimeout(timer.current);
      if (delay) timer.current = setTimeout(flush, delay);
    },
    onBlur: () => { flush(); setDraft(null); },
  };
}

type DraftProps = { value: string; onCommit: (v: string) => void; delay?: number };
function DraftInput({ value, onCommit, delay, ...rest }: DraftProps & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur">) {
  const draft = useDraft(value, onCommit, delay);
  return <input {...rest} {...draft} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }} />;
}
function DraftTextarea({ value, onCommit, delay, ...rest }: DraftProps & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange" | "onBlur">) {
  const draft = useDraft(value, onCommit, delay);
  return <textarea {...rest} {...draft} />;
}

/* ========= Color palette for bars ========= */
const COLORS = [
  "#6366F1", "#10B981", "#F59E0B", "#EF4444", "#06B6D4",
  "#A855F7", "#84CC16", "#3B82F6", "#EC4899", "#F97316",
];

/* ========= Interfaces ========= */
interface AdminViewProps {
  currentPid: string;
  poll: Poll | null;
  allPolls: Record<string, Poll>;
  counts: Record<string, number>;
  now: number;
  notice: string;
  switchPoll: (pid: string) => void;
  createNewPoll: () => Promise<boolean>;
  deletePoll: (pid: string) => Promise<void>;
  togglePollStatus: (pid: string, poll: Poll) => Promise<void>;
  patch: (fields: Record<string, unknown>) => void;
  options: Option[];
  addOption: () => void;
  removeOption: (o: Option) => void;
  emptyVotes: () => Promise<void>;
  voterRows: VoterRow[];
  votedCount: number;
  roster: string[];
  saveRosterText: (text: string) => void;
  totalVotes: number;
  graphData: GraphDatum[];
  isVisible: boolean;
  isClosed: boolean;
  saveHint: string;
  studentLink: string;
  copyStudentLink: () => void;
  resetAllToDefaults: () => Promise<void>;
  removeVoter: (row: VoterRow) => Promise<void>;
  isWorking: boolean;
  setIsFullscreen: React.Dispatch<React.SetStateAction<boolean>>;
}

interface StudentViewProps {
  desc: string;
  options: Option[];
  voteLimit: VoteLimit;
  anonymous: boolean;
  visibilityMode: Visibility;
  authMode: AuthMode;
  deadlineAt: number | null;
  isVisible: boolean;
  submitVote: (name: string, ids: string[]) => Promise<boolean>;
  totalVotes: number;
  graphData: GraphDatum[];
  isClosed: boolean;
  isWorking: boolean;
}

function CenterMessage({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen grid place-items-center text-gray-500 font-sans px-6 text-center leading-relaxed">{children}</div>;
}

function TeacherLogin() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const login = async () => {
    setBusy(true);
    setError("");
    try {
      await signInTeacher();
    } catch (e: any) {
      const code = String(e?.code ?? "");
      if (code.includes("popup-blocked")) setError("팝업이 막혀 있습니다. 브라우저에서 팝업을 허용한 뒤 다시 눌러 주세요.");
      else if (!code.includes("popup-closed") && !code.includes("cancelled-popup")) setError(`로그인하지 못했습니다. (${code || "알 수 없는 오류"})`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="min-h-screen bg-gradient-to-b from-white to-gray-50 flex items-center justify-center px-4 font-sans">
      <div className="bg-white p-6 sm:p-8 rounded-3xl shadow-[0_8px_30px_rgb(0,0,0,0.04)] border border-gray-100 flex flex-col gap-4 max-w-sm w-full">
        <div className="flex items-center gap-3 mb-2">
          <div className="h-12 w-12 rounded-2xl bg-indigo-600 text-white grid place-items-center font-bold shadow-md">V</div>
          <h1 className="text-2xl font-extrabold text-gray-800 tracking-tight">교실 투표</h1>
        </div>
        <p className="text-sm text-gray-500 leading-relaxed">선생님은 구글 계정으로 로그인하세요. 학생은 선생님이 보여 주는 QR 코드나 링크로 들어오면 됩니다.</p>
        <button onClick={login} disabled={busy} className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white p-4 rounded-2xl font-bold shadow-md mt-2 transition-all active:scale-[0.98]">
          {busy ? "로그인 중…" : "Google 계정으로 로그인"}
        </button>
        {error && <p role="alert" className="text-sm font-semibold text-rose-600">{error}</p>}
      </div>
    </div>
  );
}

/* ========= App ========= */
export default function App() {
  const [viewMode, setViewMode] = useState<"admin" | "student">(getView());
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [authError, setAuthError] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isWorking, setIsWorking] = useState(false);
  const [saveHint, setSaveHint] = useState("");
  const [notice, setNotice] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [pollId, setPollId] = useState(getPidFromURL);
  const [loaded, setLoaded] = useState<{ pid: string; data: Poll | null }>({ pid: "", data: null });
  // undefined: 불러오는 중, null: 없는 방. 방을 바꾼 직후 이전 방의 내용이 섞이지 않게 pid를 함께 확인한다
  const poll = loaded.pid === pollId ? loaded.data : undefined;
  const [votedCount, setVotedCount] = useState(0);
  const [ballots, setBallots] = useState<Record<string, RawBallot>>({});
  const [voters, setVoters] = useState<Record<string, Voter>>({});
  const [roster, setRoster] = useState<Roster>({});
  const [allPolls, setAllPolls] = useState<Record<string, Poll>>({});
  const [counts, setCounts] = useState<Record<string, number>>({});

  const isAdmin = viewMode === "admin";
  const uid = user?.uid ?? "";
  const teacher = isTeacher(user ?? null);

  useEffect(() => {
    const onHash = () => setViewMode(getView());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  /* ---------- 로그인 ---------- */
  useEffect(() => watchUser(setUser), []);
  useEffect(() => {
    if (isAdmin || user !== null) return;
    signInStudent().catch((e) => { console.error(e); setAuthError(true); });
  }, [isAdmin, user]);

  /* ---------- 서버 시각 (기기 시계가 틀려도 마감 시각을 맞춘다) ---------- */
  const [offset, setOffset] = useState(0);
  const [clock, setClock] = useState(Date.now());
  const now = clock + offset;
  useEffect(() => onValue(ref(db, ".info/serverTimeOffset"), (s) => setOffset(s.val() || 0)), []);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 10000);
    return () => clearInterval(timer);
  }, []);
  const deadlineAt = poll?.deadlineAt ?? null;
  useEffect(() => {
    if (!deadlineAt) return;
    const wait = deadlineAt - (Date.now() + offset) + 200;
    if (wait <= 0 || wait > 86400000) return;
    const timer = setTimeout(() => setClock(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [deadlineAt, offset]);

  /* ---------- 방 선택 ---------- */
  const openPoll = useCallback((pid: string) => {
    setPollId(pid);
    if (pid) localStorage.setItem(LS_PID_KEY, pid);
    else localStorage.removeItem(LS_PID_KEY);
    const u = new URL(location.href);
    if (pid) u.searchParams.set("pid", pid);
    else u.searchParams.delete("pid");
    history.replaceState({}, "", u.toString());
  }, []);

  useEffect(() => {
    if (isAdmin && teacher && !pollId) {
      const last = localStorage.getItem(LS_PID_KEY);
      if (last) openPoll(last);
    }
    // 로그인 직후 한 번만 마지막 방을 연다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, teacher]);

  useEffect(() => {
    setVotedCount(0);
    setLoaded({ pid: "", data: null });
    if (!pollId) return;
    const stopPoll = onValue(ref(db, `polls/${pollId}`),
      (s) => setLoaded({ pid: pollId, data: s.val() }),
      () => setLoaded({ pid: pollId, data: null }));
    const stopCount = onValue(ref(db, `counts/${pollId}`), (s) => setVotedCount(s.val() || 0));
    return () => { stopPoll(); stopCount(); };
  }, [pollId]);

  const isOwner = teacher && !!poll && poll.ownerUid === uid;

  // 지워졌거나 내 방이 아니면 목록으로 돌아간다
  useEffect(() => {
    if (!isAdmin || !teacher || !pollId || poll === undefined || isOwner) return;
    setNotice(poll ? "이 방은 지금 로그인한 계정으로 만든 방이 아닙니다." : "삭제되었거나 없는 방입니다.");
    openPoll("");
  }, [isAdmin, teacher, pollId, poll, isOwner, openPoll]);

  useEffect(() => {
    if (!isAdmin || !teacher) { setAllPolls({}); return; }
    return onValue(
      query(ref(db, "polls"), orderByChild("ownerUid"), equalTo(uid)),
      (s) => setAllPolls(s.val() || {}),
      (e) => { console.error(e); setNotice("투표 목록을 불러오지 못했습니다."); }
    );
  }, [isAdmin, teacher, uid]);

  const pollIds = Object.keys(allPolls).sort().join(",");
  useEffect(() => {
    if (!pollIds) return;
    const stops = pollIds.split(",").map((pid) =>
      onValue(ref(db, `counts/${pid}`), (s) => setCounts((c) => ({ ...c, [pid]: s.val() || 0 })))
    );
    return () => stops.forEach((stop) => stop());
  }, [pollIds]);

  /* ---------- 투표 상태 ---------- */
  const isClosed = !!poll && isPollClosed(poll, votedCount, now);
  const isVisibleStudent = !!poll && isResultOpen(poll, votedCount, now);
  const isVisibleAdmin = poll?.visibilityMode === "hidden" || isVisibleStudent;

  const canReadBallots = isAdmin ? isOwner : isVisibleStudent;
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    setBallots({});
    if (!pollId || !canReadBallots) return;
    let timer: ReturnType<typeof setTimeout>;
    const stop = onValue(ref(db, `ballots/${pollId}`), (s) => setBallots(s.val() || {}), () => {
      // 공개로 바뀌는 순간과 서버 시각이 조금 어긋나면 거절될 수 있어 다시 시도한다
      timer = setTimeout(() => setRetry((n) => n + 1), 3000);
    });
    return () => { stop(); clearTimeout(timer); };
  }, [pollId, canReadBallots, retry]);

  useEffect(() => {
    setVoters({});
    setRoster({});
    if (!isAdmin || !isOwner || !pollId) return;
    const stopVoters = onValue(ref(db, `voters/${pollId}`), (s) => setVoters(s.val() || {}), console.error);
    const stopRoster = onValue(ref(db, `rosters/${pollId}`), (s) => setRoster(s.val() || {}), console.error);
    return () => { stopVoters(); stopRoster(); };
  }, [isAdmin, isOwner, pollId]);

  const options = useMemo(() => tally(poll ?? null, ballots), [poll, ballots]);
  const totalVotes = useMemo(() => options.reduce((a, o) => a + o.votes, 0), [options]);
  const graphData: GraphDatum[] = useMemo(
    () => options.map((o, idx) => ({ name: o.label, votes: o.votes, _i: idx })),
    [options]
  );
  const voterRows: VoterRow[] = useMemo(() => {
    const label = (id: string) => poll?.options?.[id]?.label ?? "(삭제된 보기)";
    return Object.entries(voters)
      .map(([key, v]) => ({
        key, name: v.name || "익명 투표자", at: v.at, bid: v.bid,
        choices: v.bid ? choicesOf(ballots[v.bid]).map(label) : [],
      }))
      .sort((a, b) => a.at - b.at);
  }, [voters, ballots, poll]);

  const title = poll?.title ?? "교실 투표";
  const desc = poll?.desc ?? "";
  const expectedVoters = poll?.expectedVoters ?? 0;

  const studentLink = useMemo(() => {
    const u = new URL(location.origin + location.pathname);
    u.searchParams.set("pid", pollId);
    u.hash = "#student";
    return u.toString();
  }, [pollId]);

  /* ---------- 저장 ---------- */
  const hintTimer = useRef<ReturnType<typeof setTimeout>>();
  const hint = (msg: string) => {
    setSaveHint(msg);
    clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => setSaveHint(""), 4000);
  };

  /** 저장 작업을 실행하고 성공 여부를 돌려준다. */
  const run = async (work: () => Promise<unknown>, done: string, failed: string): Promise<boolean> => {
    setIsWorking(true);
    try {
      await work();
      if (done) hint(done);
      return true;
    } catch (e) {
      console.error(e);
      alert(failed);
      return false;
    } finally {
      setIsWorking(false);
    }
  };

  const patch = (fields: Record<string, unknown>) => {
    if (!pollId) return;
    patchPoll(pollId, fields).catch((e) => { console.error(e); alert("저장하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요."); });
  };

  const copyStudentLink = () => {
    navigator.clipboard.writeText(studentLink).then(
      () => hint("학생용 링크를 복사했어요."),
      () => alert("복사하지 못했습니다. 주소를 직접 선택해 복사해 주세요.")
    );
  };

  const switchPoll = (pid: string) => { setNotice(""); openPoll(pid); };

  const createNewPoll = () =>
    run(async () => { const pid = await createPoll(uid); setNotice(""); openPoll(pid); }, "", "새 투표 방을 만들지 못했습니다.");

  const deletePoll = async (pid: string) => {
    if (!confirm("정말 이 투표를 완전히 삭제하시겠습니까?\n(데이터 복구 불가)")) return;
    await run(async () => {
      if (pid === pollId) openPoll("");
      await deletePollData(pid);
    }, "", "투표를 삭제하지 못했습니다.");
  };

  const togglePollStatus = async (pid: string, target: Poll) => {
    const count = pid === pollId ? votedCount : counts[pid] ?? 0;
    if (!isPollClosed(target, count, now)) {
      await run(() => patchPoll(pid, { manualClosed: true }), "투표를 마감했어요.", "마감하지 못했습니다.");
      return;
    }
    // 시각이나 인원수로 마감된 방은 그 조건도 풀어야 다시 열린다
    const fields: Record<string, unknown> = { manualClosed: false };
    const cleared: string[] = [];
    if (deadlinePassed(target, now)) { fields.deadlineAt = null; cleared.push("마감 시각"); }
    if ((target.expectedVoters ?? 0) > 0 && count >= (target.expectedVoters ?? 0)) { fields.expectedVoters = 0; cleared.push("자동마감 인원"); }
    await run(() => patchPoll(pid, fields), `투표를 다시 열었어요.${cleared.length ? ` (${cleared.join(", ")} 해제)` : ""}`, "다시 열지 못했습니다.");
  };

  const addOption = () => {
    const order = Math.max(-1, ...Object.values(poll?.options ?? {}).map((o) => o.order)) + 1;
    patch({ [`options/${uuid()}`]: { label: `보기 ${options.length + 1}`, order } });
  };

  const removeOption = (o: Option) => {
    if (options.length <= 1) { alert("보기는 하나 이상 있어야 합니다."); return; }
    if (o.votes > 0 && !confirm(`"${o.label}"에 ${o.votes}표가 있습니다. 삭제하면 이 표는 결과에서 빠집니다. 삭제할까요?`)) return;
    patch({ [`options/${o.id}`]: null });
  };

  const saveRosterText = (text: string) => {
    if (!pollId) return;
    saveRoster(pollId, text.split(/[\n,]+/)).then(
      (dup) => { if (dup.length) alert(`같은 이름이 있어 한 명만 등록했습니다: ${dup.join(", ")}\n"김민준A, 김민준B"처럼 구분해 적어 주세요.`); },
      (e) => { console.error(e); alert("명단을 저장하지 못했습니다."); }
    );
  };

  const emptyVotes = async () => {
    if (!confirm("투표 기록만 모두 지울까요? 제목, 보기, 명단은 그대로 둡니다.\n(복구 불가)")) return;
    await run(() => clearVotes(pollId), "투표 기록을 비웠어요.", "투표 기록을 비우지 못했습니다.");
  };

  const resetAllToDefaults = async () => {
    if (!confirm("현재 방의 모든 설정, 명단, 결과를 기본값으로 초기화할까요?\n(복구 불가)")) return;
    await run(() => resetPoll(pollId, uid), "기본값으로 초기화했어요.", "초기화 중 오류가 발생했습니다.");
  };

  const removeVoter = async (row: VoterRow) => {
    if (!row.bid || !confirm(`${row.name}의 투표를 삭제할까요?\n(삭제하면 다시 투표할 수 있습니다)`)) return;
    await run(() => removeVoterData(pollId, row.key, row.bid!), "투표를 삭제했어요.", "투표 삭제 중 오류가 발생했습니다.");
  };

  const submitVote = async (name: string, ids: string[]): Promise<boolean> => {
    if (!poll) return false;
    setIsWorking(true);
    try {
      const result = await castVote(pollId, poll, uid, name, ids);
      if (result === "ok") return true;
      if (result === "not-in-roster") alert("선생님이 등록하신 명단에 없는 이름(번호)입니다.\n정확하게 입력했는지 확인해 주세요.");
      else if (result === "already") alert(poll.anonymous && poll.authMode !== "roster"
        ? "이 기기에서 이미 투표했습니다."
        : "이 이름(번호)으로 이미 투표했습니다. 이번 투표는 저장되지 않았습니다.\n본인이 투표한 적이 없다면 선생님께 말씀드리세요.");
      else alert("투표가 마감되었거나 설정이 바뀌어 저장되지 않았습니다. 화면을 확인하고 다시 시도해 주세요.");
      return false;
    } catch (e) {
      console.error(e);
      alert("제출 중 오류가 발생했습니다. 다시 시도해 주세요.");
      return false;
    } finally {
      setIsWorking(false);
    }
  };

  /* ---------- JSON / CSV ---------- */
  const download = (filename: string, text: string, mime: string) => {
    const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
    const a = document.createElement("a");
    a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

  const saveJSON = () => {
    if (!poll) return;
    download(`vote-result-${stamp()}.json`, JSON.stringify(exportPoll(pollId, poll, roster, voters, ballots), null, 2), "application/json");
    hint("JSON으로 저장했어요.");
  };

  const saveCSV = () => {
    const cell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const rows = [["보기", "득표수"], ...options.map((o) => [o.label, String(o.votes)])];
    // 맨 앞의 BOM이 있어야 엑셀에서 한글이 깨지지 않는다
    download(`vote-summary-${stamp()}.csv`, "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n"), "text/csv");
    hint("CSV 요약을 저장했어요.");
  };

  const loadFromFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !poll) return;
    if (!confirm("현재 방의 설정, 명단, 투표 결과를 파일 내용으로 바꿀까요?")) return;
    await run(async () => importPoll(pollId, poll, JSON.parse(await file.text())), "JSON에서 불러왔어요.", "불러오지 못했어요. 이 앱에서 저장한 JSON 파일인지 확인하세요.");
  };

  /* ---------- 화면 ---------- */
  if (authError && !isAdmin) return <CenterMessage>접속하지 못했습니다. 인터넷 연결을 확인하고 새로고침해 주세요.</CenterMessage>;
  if (user === undefined || (!isAdmin && !user)) return <CenterMessage>불러오는 중입니다…</CenterMessage>;
  if (isAdmin && !teacher) return <TeacherLogin />;
  if (!isAdmin && pollId && poll === undefined) return <CenterMessage>불러오는 중입니다…</CenterMessage>;
  if (!isAdmin && !poll?.ownerUid) {
    return <CenterMessage>없거나 지금은 쓸 수 없는 투표입니다.<br />선생님께 새 QR 코드나 링크를 받아 다시 들어와 주세요.</CenterMessage>;
  }

  /* ========= 📺 전자칠판(전체화면) 발표 모드 ========= */
  if (isAdmin && poll && isFullscreen) {
    return (
      <div className="fixed inset-0 z-50 bg-[#111827] text-white flex flex-col font-sans overflow-hidden animate-fadeIn">
        <div className="flex justify-between items-center p-6 md:p-8">
          <div className="flex items-center gap-4">
            <div className="h-14 w-14 shrink-0 rounded-2xl bg-gradient-to-br from-indigo-500 to-purple-600 text-white grid place-items-center font-bold text-xl shadow-lg">V</div>
            <div>
              <h1 className="text-3xl md:text-5xl font-extrabold tracking-tight">{title}</h1>
              <p className="text-gray-400 mt-2 text-lg md:text-xl">{desc}</p>
            </div>
          </div>
          <button 
            onClick={() => setIsFullscreen(false)}
            aria-label="발표 모드 닫기"
            className="p-3 bg-white/10 hover:bg-white/20 rounded-full transition-colors"
          >
            <svg fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-8 h-8">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 flex flex-col md:flex-row p-6 md:p-8 pt-0 gap-8 h-full min-h-0">
          <div className="w-full md:w-1/3 flex flex-col gap-6 shrink-0">
            <div className="bg-white/5 rounded-[2rem] p-8 flex flex-col items-center justify-center border border-white/10 flex-1">
              <h2 className="text-2xl font-bold mb-6 text-indigo-200">투표 참여하기</h2>
              <div className="bg-white p-6 rounded-3xl shadow-2xl mb-6">
                <QRCode value={studentLink} size={280} className="w-full max-w-[280px] h-auto" />
              </div>
              <p className="text-xl text-gray-300 font-medium">스마트폰 카메라로 스캔하세요!</p>
            </div>
            
            <div className="bg-white/5 rounded-[2rem] p-8 border border-white/10">
              <div className="flex items-end justify-between mb-4">
                <h3 className="text-2xl font-bold text-gray-200">투표 진행 현황</h3>
                <div className="text-4xl font-extrabold text-emerald-400">
                  {votedCount}<span className="text-2xl text-gray-500 font-medium ml-1">{expectedVoters > 0 ? `/ ${expectedVoters}명` : '명'}</span>
                </div>
              </div>
              <div className="w-full h-6 bg-gray-800 rounded-full overflow-hidden shadow-inner">
                <div 
                  className="h-full bg-gradient-to-r from-emerald-500 to-emerald-400 transition-all duration-1000 ease-out rounded-full" 
                  style={{ width: `${expectedVoters ? Math.min(100, (votedCount / expectedVoters) * 100) : (votedCount > 0 ? 100 : 0)}%` }} 
                />
              </div>
              {isClosed && (
                <div className="mt-6 p-4 bg-rose-500/20 border border-rose-500/30 rounded-xl text-center text-rose-300 font-bold text-xl animate-pulse">
                  투표가 마감되었습니다!
                </div>
              )}
            </div>
          </div>

          <div className="w-full md:w-2/3 bg-white/5 rounded-[2rem] border border-white/10 p-8 flex flex-col min-h-0">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-2xl font-bold text-indigo-200">실시간 결과 (총 {totalVotes}표)</h2>
            </div>
            <div className="flex-1 w-full min-h-0">
              {isVisibleAdmin ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={graphData} margin={{ top: 30, right: 10, bottom: 30, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.1} vertical={false} stroke="#FFFFFF" />
                    <XAxis
                      dataKey="name"
                      interval={0}
                      angle={0}
                      tick={{ fontSize: 18, fill: '#E5E7EB', fontFamily: "Inter, system-ui, sans-serif", fontWeight: 600 }}
                      axisLine={false}
                      tickLine={false}
                      dy={20}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 16, fill: '#6B7280', fontFamily: "Inter, system-ui, sans-serif" }}
                      axisLine={false}
                      tickLine={false}
                      width={40}
                    />
                    <Bar
                      dataKey="votes"
                      radius={[12, 12, 0, 0]}
                      barSize={80}
                      isAnimationActive
                      animationDuration={1000}
                      animationEasing="ease-out"
                    >
                      {graphData.map((d: GraphDatum) => (
                        <Cell key={d._i} fill={COLORS[d._i % COLORS.length]} />
                      ))}
                      <LabelList
                        dataKey="votes"
                        position="top"
                        style={{ fontSize: 28, fill: '#FFFFFF', fontWeight: 800, fontFamily: "Inter, system-ui, sans-serif" }}
                        dy={-10}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-gray-400">
                   <svg className="w-24 h-24 mb-6 text-gray-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                  </svg>
                  <p className="text-3xl font-bold text-gray-500">결과 비공개 상태입니다</p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }
  /* ============================================== */
  return (
    <div className="min-h-screen bg-[#F9FAFB] text-gray-900 flex flex-col font-sans selection:bg-indigo-100 selection:text-indigo-900">
      <header className="sticky top-0 z-20 bg-white/80 backdrop-blur-md border-b border-gray-200/80 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 w-full">
            <div className="h-10 w-10 shrink-0 rounded-2xl bg-gradient-to-br from-indigo-500 to-indigo-600 text-white grid place-items-center font-bold shadow-sm">V</div>
            <div className="min-w-0 flex-1">
              {isAdmin && poll ? (
                <DraftInput
                  key={pollId}
                  className="text-lg sm:text-xl font-bold text-gray-900 bg-transparent border-b border-transparent focus:border-indigo-400 outline-none px-1 rounded w-full truncate placeholder-gray-300"
                  value={title}
                  onCommit={(v) => patch({ title: v })}
                  delay={600}
                  maxLength={200}
                  aria-label="제목"
                  placeholder="투표 제목을 입력하세요"
                />
              ) : (
                <div className="text-lg sm:text-xl font-bold text-gray-900 truncate px-1">{title}</div>
              )}
            </div>
          </div>

          {isAdmin ? (
            <button onClick={() => { openPoll(""); void signOutTeacher(); }} title={user?.email ?? ""} className="px-3.5 py-2 rounded-xl bg-white border border-gray-200 hover:bg-gray-50 hover:border-gray-300 text-sm font-medium transition-colors text-gray-700 whitespace-nowrap shrink-0">로그아웃</button>
          ) : (
            <div className="text-xs font-semibold tracking-wide text-indigo-600 bg-indigo-50 px-3 py-1.5 rounded-full shrink-0 border border-indigo-100 hidden sm:block">학생 화면</div>
          )}
        </div>

        {isAdmin && poll && (
          <div className="border-t border-gray-100 bg-white/50">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center gap-3 text-sm">
              <span className="px-3 py-1 rounded-full bg-white border border-gray-200 text-gray-700 font-semibold shadow-sm">투표 {votedCount}{expectedVoters > 0 ? `/${expectedVoters}` : ""}</span>
              {isClosed ? (
                <span className="px-3 py-1 rounded-full bg-rose-50 text-rose-700 border border-rose-200 font-semibold shadow-sm">마감됨</span>
              ) : (
                <span className="px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold shadow-sm">진행중</span>
              )}
              <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden ml-2 min-w-[60px] max-w-xs shadow-inner">
                <div className="h-full bg-indigo-500 transition-all duration-500 rounded-full" style={{ width: `${expectedVoters ? Math.min(100, (votedCount / expectedVoters) * 100) : 0}%` }} />
              </div>
              <div className="flex items-center gap-2 ml-auto">
                <button onClick={saveJSON} className="px-3.5 py-2 rounded-xl bg-white border border-gray-200 hover:bg-gray-50 hover:border-gray-300 text-sm font-medium transition-colors text-gray-700 whitespace-nowrap" disabled={isWorking}>JSON 저장</button>
                <button onClick={saveCSV} className="px-3.5 py-2 rounded-xl bg-white border border-gray-200 hover:bg-gray-50 hover:border-gray-300 text-sm font-medium transition-colors text-gray-700 whitespace-nowrap" disabled={isWorking}>CSV 저장</button>
                <button onClick={() => fileInputRef.current?.click()} className="px-3.5 py-2 rounded-xl bg-white border border-gray-200 hover:bg-gray-50 hover:border-gray-300 text-sm font-medium transition-colors text-gray-700 whitespace-nowrap" disabled={isWorking}>불러오기</button>
                <input ref={fileInputRef} type="file" accept="application/json,.json" className="hidden" onChange={loadFromFile} />
              </div>
            </div>
          </div>
        )}
      </header>

      <div className="flex-1 w-full max-w-7xl mx-auto">
        {isAdmin ? (
          <AdminView
            {...{
              currentPid: pollId, poll: poll ?? null, allPolls, counts, now, notice,
              switchPoll, createNewPoll, deletePoll, togglePollStatus,
              patch, options, addOption, removeOption, emptyVotes,
              voterRows, votedCount, roster: rosterNames(roster), saveRosterText,
              totalVotes, graphData, isVisible: isVisibleAdmin, isClosed,
              saveHint, studentLink, copyStudentLink,
              resetAllToDefaults, removeVoter, isWorking, setIsFullscreen,
            }}
          />
        ) : (
          <StudentView
            key={pollId}
            {...{
              desc, options, totalVotes, graphData, isClosed, isWorking, submitVote, deadlineAt,
              voteLimit: poll?.voteLimit ?? 1,
              anonymous: !!poll?.anonymous,
              visibilityMode: poll?.visibilityMode ?? "always",
              authMode: poll?.authMode ?? "open",
              isVisible: isVisibleStudent,
            }}
          />
        )}
      </div>

      {isAdmin && poll && (
        <footer className="w-full bg-white border-t border-gray-200 py-6 mt-auto">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 text-xs text-gray-400 flex flex-col sm:flex-row justify-between items-center gap-3">
            <span className="flex items-center gap-2">현재 방 ID: <span className="font-mono bg-gray-100 px-2 py-1 rounded-md text-gray-600 font-semibold tracking-wider">{pollId}</span></span>
            <span className="font-medium">Made for classroom by 교무</span>
          </div>
        </footer>
      )}
    </div>
  );
}

/* ========= Admin View ========= */
function AdminView(props: AdminViewProps) {
  const {
    currentPid, poll, allPolls, counts, now, notice, switchPoll, createNewPoll, deletePoll, togglePollStatus,
    patch, options, addOption, removeOption, emptyVotes,
    voterRows, votedCount, roster, saveRosterText,
    totalVotes, graphData, isVisible, isClosed,
    saveHint, studentLink, copyStudentLink,
    resetAllToDefaults, removeVoter, isWorking, setIsFullscreen,
  } = props;

  const [tab, setActiveTab] = useState<'list' | 'settings' | 'results' | 'voters' | 'link'>('list');
  const activeTab = poll ? tab : 'list';
  const [showLink, setShowLink] = useState(false);

  const desc = poll?.desc ?? "";
  const voteLimit = poll?.voteLimit ?? 1;
  const anonymous = !!poll?.anonymous;
  const visibilityMode = poll?.visibilityMode ?? "always";
  const authMode = poll?.authMode ?? "open";
  const deadlineAt = poll?.deadlineAt ?? null;
  // 투표가 시작된 뒤 참여 방식을 바꾸면 같은 학생이 두 번 투표할 수 있다
  const modeLocked = votedCount > 0;

  const allPollsArray = useMemo(() => {
    return Object.entries(allPolls)
      .map(([pid, data]) => ({ ...data, pid }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }, [allPolls]);

  const getTabClass = (tabId: string) => {
    const isActive = activeTab === tabId;
    return `flex items-center gap-3 px-4 py-3 rounded-2xl transition-all font-semibold text-sm whitespace-nowrap cursor-pointer select-none disabled:opacity-40 disabled:cursor-not-allowed ${
      isActive 
        ? 'bg-indigo-50 text-indigo-700 shadow-sm border border-indigo-100' 
        : 'text-gray-500 hover:bg-white hover:text-gray-800 hover:shadow-sm border border-transparent'
    }`;
  };

  return (
    <div className="flex flex-col md:flex-row gap-6 p-4 sm:p-6 w-full">
      <aside className="w-full md:w-56 shrink-0 md:sticky top-[100px] self-start z-10">
        <nav className="flex md:flex-col gap-2 overflow-x-auto pb-2 md:pb-0 hide-scrollbar scroll-smooth">
          <button onClick={() => setActiveTab('list')} className={getTabClass('list')}>
            <svg fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6A2.25 2.25 0 016 3.75h2.25A2.25 2.25 0 0110.5 6v2.25a2.25 2.25 0 01-2.25 2.25H6a2.25 2.25 0 01-2.25-2.25V6zM3.75 15.75A2.25 2.25 0 016 13.5h2.25a2.25 2.25 0 012.25 2.25V18a2.25 2.25 0 01-2.25 2.25H6A2.25 2.25 0 013.75 18v-2.25zM13.5 6a2.25 2.25 0 012.25-2.25H18A2.25 2.25 0 0120.25 6v2.25A2.25 2.25 0 0118 10.5h-2.25a2.25 2.25 0 01-2.25-2.25V6zM13.5 15.75a2.25 2.25 0 012.25-2.25H18a2.25 2.25 0 012.25 2.25V18A2.25 2.25 0 0118 20.25h-2.25A2.25 2.25 0 0113.5 18v-2.25z" />
            </svg>
            전체 투표 목록
          </button>
          
          <div className="hidden md:block my-2 border-t border-gray-200/60 mx-2"></div>

          <button onClick={() => setActiveTab('settings')} disabled={!poll} className={getTabClass('settings')}>
            <svg fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            현재 투표 설정
          </button>
          <button onClick={() => setActiveTab('results')} disabled={!poll} className={getTabClass('results')}>
            <svg fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" />
            </svg>
            실시간 결과 보기
          </button>
          <button onClick={() => setActiveTab('voters')} disabled={!poll} className={getTabClass('voters')}>
            <svg fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z" />
            </svg>
            투표자 목록
          </button>
          <button onClick={() => setActiveTab('link')} disabled={!poll} className={getTabClass('link')}>
            <svg fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
            </svg>
            학생용 화면 링크
          </button>
        </nav>
      </aside>

      <main className="flex-1 min-w-0 pb-12">

        {activeTab === 'list' && (
          <div className="space-y-6 max-w-4xl animate-fadeIn">
            <div className="bg-white rounded-3xl shadow-[0_2px_10px_rgb(0,0,0,0.02)] border border-gray-100 p-6 sm:p-8">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-8 gap-4 border-b border-gray-100 pb-6">
                <div>
                  <h2 className="text-2xl font-bold text-gray-800">모든 투표 목록</h2>
                  <p className="text-sm text-gray-500 mt-1">총 {allPollsArray.length}개의 투표 방이 있습니다.</p>
                </div>
                <button 
                  onClick={async () => {
                    if (await createNewPoll()) setActiveTab('settings');
                  }} 
                  className="px-5 py-3 text-sm font-bold rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 shadow-md transition-all active:scale-95 flex items-center justify-center gap-2"
                  disabled={isWorking}
                >
                  <svg fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-5 h-5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                  </svg>
                  새 투표 방 만들기
                </button>
              </div>

              {notice && <p role="status" className="mb-5 text-sm font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">{notice}</p>}
              {allPollsArray.length === 0 && (
                <p className="text-center py-12 text-gray-500 bg-gray-50 rounded-2xl border-2 border-dashed border-gray-200">아직 만든 투표가 없습니다. "새 투표 방 만들기"를 눌러 시작하세요.</p>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {allPollsArray.map((pollData) => {
                  const p_votedCount = counts[pollData.pid] ?? 0;
                  const p_isClosed = isPollClosed(pollData, p_votedCount, now);
                  const isActive = currentPid === pollData.pid;

                  return (
                    <div key={pollData.pid} className={`p-5 rounded-2xl border-2 transition-all group ${isActive ? 'border-indigo-500 bg-indigo-50/30 shadow-sm' : 'border-gray-200 hover:border-indigo-300 hover:shadow-md bg-white'}`}>
                      <div className="flex items-start justify-between mb-3 gap-2">
                        <div className="min-w-0">
                          <h3 className="font-bold text-lg text-gray-800 truncate" title={pollData.title || "제목 없음"}>
                            {pollData.title || "제목 없음"}
                          </h3>
                          <div className="text-xs text-gray-400 font-mono mt-1">ID: {pollData.pid}</div>
                        </div>
                        {p_isClosed ? (
                          <span className="shrink-0 px-2.5 py-1 rounded-lg bg-rose-50 text-rose-600 border border-rose-200 text-xs font-bold">마감됨</span>
                        ) : (
                          <span className="shrink-0 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-600 border border-emerald-200 text-xs font-bold">진행중</span>
                        )}
                      </div>
                      
                      <div className="flex items-center gap-4 text-sm text-gray-600 mb-5">
                        <div className="flex items-center gap-1.5">
                          <svg fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4 text-gray-400"><path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z" /></svg>
                          <span className="font-semibold">{p_votedCount}명 참여</span>
                        </div>
                        <div className="text-xs text-gray-400">
                          {pollData.createdAt ? new Date(pollData.createdAt).toLocaleDateString() : '날짜 없음'}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 pt-4 border-t border-gray-100">
                        <button 
                          onClick={() => {
                            switchPoll(pollData.pid);
                            setActiveTab('settings');
                          }}
                          className={`flex-1 py-2 text-sm font-bold rounded-xl transition ${isActive ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-indigo-50 hover:text-indigo-700'}`}
                        >
                          {isActive ? '현재 관리중' : '관리(입장)'}
                        </button>
                        <button 
                          onClick={() => togglePollStatus(pollData.pid, pollData)}
                          className="px-3 py-2 text-sm font-semibold rounded-xl bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 transition"
                        >
                          {p_isClosed ? '재개' : '마감'}
                        </button>
                        <button 
                          onClick={() => deletePoll(pollData.pid)}
                          className="px-3 py-2 text-sm font-semibold rounded-xl bg-white border border-rose-100 text-rose-500 hover:bg-rose-50 transition"
                        >
                          삭제
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
        
        {activeTab === 'settings' && (
          <div className="space-y-6 max-w-3xl animate-fadeIn">
            <div className="bg-white rounded-3xl shadow-[0_2px_10px_rgb(0,0,0,0.02)] border border-gray-100 p-6 sm:p-8">
              <h2 className="text-xl font-bold text-gray-800 mb-5">현재 방 기본 설정</h2>
              <label className="text-sm font-semibold text-gray-700 block mb-2">투표 설명 안내문</label>
              <DraftTextarea
                key={`desc-${currentPid}`}
                value={desc === DEFAULT_DESC ? "" : desc}
                onCommit={(v) => patch({ desc: v })}
                delay={600}
                maxLength={2000}
                className="w-full p-4 border border-gray-200 rounded-2xl outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-gray-50 focus:bg-white transition-all text-sm sm:text-base leading-relaxed resize-none"
                rows={3}
                placeholder={DEFAULT_DESC}
              />

              <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-8 border-b border-gray-100 pb-8">
                <div className="space-y-5">
                  <div className="flex items-center justify-between p-1">
                    <span className="text-sm font-semibold text-gray-700">투표 방식</span>
                    <select
                      value={voteLimit}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) => patch({ voteLimit: Number(e.target.value) })}
                      className="border border-gray-200 rounded-xl px-4 py-2 text-sm sm:text-base bg-white focus:ring-2 focus:ring-indigo-500 outline-none font-medium text-gray-800 cursor-pointer"
                      disabled={isWorking}
                    >
                      <option value={1}>1인 1표</option>
                      <option value={2}>1인 2표</option>
                    </select>
                  </div>

                  <div className="flex items-center justify-between p-1">
                    <span className="text-sm font-semibold text-gray-700">익명 모드</span>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input type="checkbox" className="sr-only peer" checked={anonymous} onChange={(e: React.ChangeEvent<HTMLInputElement>) => patch({ anonymous: e.target.checked })} disabled={isWorking || modeLocked} />
                      <div className="w-12 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-indigo-200 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
                    </label>
                  </div>
                </div>

                <div className="space-y-5">
                  <div className="flex items-center justify-between p-1">
                    <span className="text-sm font-semibold text-gray-700">결과 공개 시점</span>
                    <select
                      value={visibilityMode}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) => patch({ visibilityMode: e.target.value })}
                      className="border border-gray-200 rounded-xl px-4 py-2 text-sm sm:text-base bg-white focus:ring-2 focus:ring-indigo-500 outline-none font-medium text-gray-800 cursor-pointer"
                      disabled={isWorking}
                    >
                      <option value="always">항상 공개</option>
                      <option value="hidden">항상 숨김</option>
                      <option value="deadline">마감 후 공개</option>
                    </select>
                  </div>

                  {visibilityMode === "deadline" && (
                    <div className="w-full pt-1">
                      <DraftInput
                        key={`deadline-${currentPid}`}
                        type="datetime-local"
                        aria-label="마감 시각"
                        className="border border-gray-200 rounded-xl px-4 py-2 text-sm sm:text-base w-full bg-white focus:ring-2 focus:ring-indigo-500 outline-none font-medium text-gray-800"
                        value={toLocalInput(deadlineAt)}
                        onCommit={(v) => patch({ deadlineAt: v ? new Date(v).getTime() : null })}
                        disabled={isWorking}
                      />
                      <p className="text-[11px] text-gray-400 font-medium mt-1.5">이 시각에 투표가 마감되고 결과가 공개됩니다. 그 전에 직접 마감해도 결과가 공개됩니다.</p>
                    </div>
                  )}

                  <div className="flex items-center justify-between p-1">
                    <div className="flex flex-col">
                      <span className="text-sm font-semibold text-gray-700">투표 인원 자동마감</span>
                      <span className="text-[11px] text-gray-400 font-medium mt-0.5">0 입력 시 자동마감 안함</span>
                    </div>
                    <DraftInput
                      key={`expected-${currentPid}`}
                      type="text" inputMode="numeric"
                      aria-label="자동마감 인원"
                      className="w-24 border border-gray-200 rounded-xl px-4 py-2 text-sm sm:text-base text-right bg-white focus:ring-2 focus:ring-indigo-500 outline-none font-bold text-gray-800"
                      value={String(poll?.expectedVoters ?? 0)}
                      onCommit={(v) => patch({ expectedVoters: Math.min(9999, parseInt(v.replace(/\D/g, "") || "0", 10)) })}
                      placeholder="예: 25"
                      disabled={isWorking}
                    />
                  </div>
                </div>
              </div>

              <div className="mt-8 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex flex-col">
                    <span className="text-base font-bold text-gray-800">참여자 인증 방식 (신뢰성 강화)</span>
                    <span className="text-xs text-gray-500 mt-1">학생들이 장난으로 여러 번 투표하는 것을 방지합니다.</span>
                  </div>
                  <select
                    value={authMode}
                    aria-label="참여자 인증 방식"
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) => patch({ authMode: e.target.value })}
                    className="border border-indigo-200 rounded-xl px-4 py-2 text-sm sm:text-base bg-indigo-50 text-indigo-900 font-bold focus:ring-2 focus:ring-indigo-500 outline-none cursor-pointer"
                    disabled={isWorking || modeLocked}
                  >
                    <option value="open">누구나 참여 (기본)</option>
                    <option value="roster">명단 확인 (사전 등록만)</option>
                  </select>
                </div>
                
                {modeLocked && <p className="text-xs font-semibold text-gray-500">이미 투표한 사람이 있어 익명 모드와 인증 방식은 바꿀 수 없습니다. 바꾸려면 아래 "투표 기록 비우기"를 먼저 하세요.</p>}

                {authMode === 'roster' && (
                  <div className="animate-fadeIn bg-gray-50 p-5 rounded-2xl border border-gray-200 mt-4">
                    <label className="text-sm font-semibold text-gray-700 block mb-2">
                      학급 명렬표 (이름 또는 번호 입력)
                    </label>
                    <DraftTextarea
                      key={`roster-${currentPid}`}
                      placeholder="투표할 학생들의 이름이나 번호를 줄바꿈(Enter)이나 쉼표(,)로 구분해서 적어주세요.&#13;&#10;예) 1번, 2번, 3번... 또는 김철수, 홍길동..."
                      value={roster.join("\n")}
                      onCommit={saveRosterText}
                      className="w-full p-4 border border-gray-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 bg-white transition-all text-sm leading-relaxed"
                      rows={4}
                    />
                    <div className="mt-2 text-xs text-gray-500 flex justify-between px-1">
                      <span>* 입력 후 영역 바깥을 클릭하면 자동 저장됩니다.</span>
                      <span className="font-bold text-indigo-600">등록된 명단: {roster.length}명</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="mt-8 pt-5 border-t border-gray-100 flex items-center justify-between">
                <div className="text-sm font-medium text-gray-600 bg-gray-50 px-4 py-2 rounded-xl border border-gray-200">
                  참여: <span className="font-bold text-indigo-600">{votedCount}</span>명 <span className="mx-2 text-gray-300">|</span> 
                  총 표수: <span className="font-bold text-indigo-600">{totalVotes}</span>표
                </div>
                <div className="flex items-center gap-3">
                  {saveHint && <span className="text-sm text-emerald-600 font-bold bg-emerald-50 px-3 py-1.5 rounded-lg animate-pulse">{saveHint}</span>}
                  {!isClosed ? (
                    <button onClick={() => poll && togglePollStatus(currentPid, poll)} className="px-5 py-2.5 text-sm font-bold rounded-xl bg-rose-50 text-rose-600 border border-rose-200 hover:bg-rose-100 hover:text-rose-700 transition-colors shadow-sm" disabled={isWorking}>방 수동 마감</button>
                  ) : (
                    <button onClick={() => poll && togglePollStatus(currentPid, poll)} className="px-5 py-2.5 text-sm font-bold rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-200 hover:bg-emerald-100 hover:text-emerald-700 transition-colors shadow-sm" disabled={isWorking}>방 투표 재개</button>
                  )}
                </div>
              </div>
            </div>

            <div className="bg-white rounded-3xl shadow-[0_2px_10px_rgb(0,0,0,0.02)] border border-gray-100 p-6 sm:p-8">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-6 gap-4">
                <h2 className="text-xl font-bold text-gray-800">보기 (항목) 설정</h2>
                <div className="flex items-center gap-2">
                  <button onClick={addOption} className="px-4 py-2.5 text-sm font-bold rounded-xl bg-indigo-50 text-indigo-700 hover:bg-indigo-100 transition-colors" disabled={isWorking}>+ 항목 추가</button>
                  <span className="text-xs font-medium text-gray-400">바꾸면 자동으로 저장됩니다</span>
                </div>
              </div>
              
              <ul className="space-y-3">
                {options.map((o: Option, idx: number) => (
                  <li key={o.id} className="flex items-center gap-3 bg-white p-2.5 sm:p-3 rounded-2xl border border-gray-200 shadow-sm hover:border-indigo-300 hover:shadow-md transition-all group">
                    <span
                      className="h-8 w-8 shrink-0 rounded-xl shadow-inner ml-1"
                      style={{ backgroundColor: COLORS[idx % COLORS.length] }}
                    />
                    <DraftInput
                      className="flex-1 bg-transparent border-none px-3 py-2 text-base font-medium text-gray-800 outline-none w-full min-w-0"
                      value={o.label}
                      onCommit={(v) => patch({ [`options/${o.id}/label`]: v })}
                      delay={600}
                      maxLength={200}
                      aria-label={`보기 ${idx + 1} 이름`}
                      placeholder={`보기 ${idx + 1}`}
                    />
                    <div className="flex items-center gap-3 shrink-0 pr-1">
                      <span className="text-sm font-bold text-gray-400 bg-gray-50 px-3 py-1.5 rounded-lg">{o.votes}표</span>
                      <button onClick={() => removeOption(o)} className="p-2 text-gray-400 hover:text-rose-500 hover:bg-rose-50 rounded-xl transition-colors" disabled={isWorking} aria-label="삭제">
                        <svg fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                        </svg>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              
              <div className="mt-8 pt-5 border-t border-gray-100 flex items-center justify-between">
                <button onClick={resetAllToDefaults} className="px-5 py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-600 font-bold text-sm transition-colors" disabled={isWorking}>전체 데이터 초기화 (위험)</button>
                <button onClick={emptyVotes} className="px-5 py-2.5 rounded-xl bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 font-bold text-sm shadow-sm transition-colors" disabled={isWorking}>투표 기록 비우기</button>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'results' && (
          <div className="space-y-6 max-w-4xl animate-fadeIn">
            <div className="bg-white rounded-3xl shadow-[0_2px_10px_rgb(0,0,0,0.02)] border border-gray-100 p-6 sm:p-8 flex flex-col h-[550px]">
              <div className="flex items-center justify-between mb-8">
                <div className="flex items-center gap-4">
                  <h2 className="text-xl font-bold text-gray-800">실시간 투표 결과</h2>
                  <div className="text-sm font-bold px-4 py-2 bg-indigo-50 text-indigo-700 rounded-xl border border-indigo-100 hidden sm:block">참여 {votedCount}명 · 총 {totalVotes}표</div>
                </div>
                <button 
                  onClick={() => setIsFullscreen(true)}
                  className="flex items-center gap-2 px-5 py-2.5 bg-gray-900 text-white rounded-xl text-sm font-bold shadow-md hover:bg-gray-800 hover:shadow-lg transition-all active:scale-95"
                >
                  <svg fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
                  </svg>
                  <span className="hidden sm:inline">전자칠판 모드 열기</span>
                </button>
              </div>
              
              <div className="flex-1 w-full min-h-0">
                {isVisible ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={graphData} margin={{ top: 20, right: 10, bottom: 20, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.3} vertical={false} stroke="#9CA3AF" />
                      <XAxis
                        dataKey="name"
                        interval={0}
                        angle={-15}
                        textAnchor="end"
                        height={50}
                        tick={{ fontSize: 13, fill: '#4B5563', fontFamily: "Inter, system-ui, sans-serif", fontWeight: 500 }}
                        axisLine={false}
                        tickLine={false}
                        dy={10}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fontSize: 13, fill: '#4B5563', fontFamily: "Inter, system-ui, sans-serif", fontWeight: 500 }}
                        axisLine={false}
                        tickLine={false}
                        width={40}
                      />
                      <Tooltip formatter={(v: number) => [`${v} 표`, '득표수']} cursor={{fill: '#F3F4F6', opacity: 0.5}} contentStyle={{ borderRadius: '16px', border: 'none', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)', padding: '12px 16px', fontWeight: 'bold' }} />
                      <Bar
                        dataKey="votes"
                        radius={[8, 8, 0, 0]}
                        barSize={56}
                        isAnimationActive
                        animationDuration={700}
                        animationEasing="ease-out"
                      >
                        {graphData.map((d: GraphDatum) => (
                          <Cell key={d._i} fill={COLORS[d._i % COLORS.length]} />
                        ))}
                        <LabelList
                          dataKey="votes"
                          position="top"
                          style={{ fontSize: 15, fill: '#374151', fontWeight: 800, fontFamily: "Inter, system-ui, sans-serif" }}
                          dy={-5}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-gray-400 bg-gray-50 rounded-2xl border-2 border-dashed border-gray-200">
                    <svg className="w-14 h-14 mb-4 text-gray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                    </svg>
                    <p className="font-bold text-gray-500">설정에 의해 결과가 비공개 상태입니다</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'voters' && (
          <div className="space-y-6 max-w-3xl animate-fadeIn">
            <div className="bg-white rounded-3xl shadow-[0_2px_10px_rgb(0,0,0,0.02)] border border-gray-100 p-6 sm:p-8">
              <div className="flex items-center justify-between mb-6 border-b border-gray-100 pb-5">
                <h2 className="text-xl font-bold text-gray-800">방 투표자 상세 목록</h2>
                <span className="text-sm font-bold px-4 py-1.5 bg-gray-100 rounded-xl text-gray-700">총 {voterRows.length}명 참여</span>
              </div>
              
              {anonymous && <p className="mb-5 text-sm font-medium text-gray-600 bg-gray-50 border border-gray-200 rounded-xl px-4 py-3">익명 투표에서는 누가 무엇을 골랐는지 선생님도 볼 수 없습니다. 그래서 한 사람의 표만 골라 지울 수도 없습니다.</p>}
              {voterRows.length === 0 ? (
                <div className="text-center py-16 bg-gray-50 rounded-2xl border-2 border-dashed border-gray-200">
                  <p className="text-gray-500 font-bold text-lg">아직 제출된 투표가 없습니다.</p>
                </div>
              ) : (
                <ul className="divide-y divide-gray-100 pr-2 max-h-[600px] overflow-y-auto custom-scrollbar">
                  {voterRows.map((row) => (
                    <li key={row.key} className="flex items-center justify-between py-4 hover:bg-gray-50 px-4 rounded-2xl transition-colors">
                      <div className="min-w-0 flex-1 pr-4">
                        <div className="font-bold text-gray-800 text-lg truncate">{row.name}</div>
                        <div className="text-sm font-medium text-gray-400 mt-1">{new Date(row.at).toLocaleString()}</div>
                      </div>
                      {row.bid && (
                        <div className="flex items-center gap-4 shrink-0">
                          <div className="text-sm font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 px-3 py-1.5 rounded-xl truncate max-w-[120px] sm:max-w-[240px]" title={row.choices.join(", ")}>
                            {row.choices.join(", ")}
                          </div>
                          <button onClick={() => removeVoter(row)} disabled={isWorking} className="px-3 py-2 text-sm font-bold rounded-xl bg-white border border-gray-200 text-gray-500 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 shadow-sm transition-colors">
                            삭제
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {activeTab === 'link' && (
          <div className="space-y-6 max-w-2xl animate-fadeIn">
            <div className="bg-white rounded-3xl shadow-[0_2px_10px_rgb(0,0,0,0.02)] border border-gray-100 p-6 sm:p-8">
              <div className="flex items-center justify-between mb-8 border-b border-gray-100 pb-5">
                <h2 className="text-xl font-bold text-gray-800">학생 공유용 주소 및 QR코드</h2>
                <div className="flex items-center gap-3">
                  <button onClick={() => setShowLink((v: boolean) => !v)} className="px-4 py-2.5 text-sm font-bold rounded-xl bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 shadow-sm transition-colors">{showLink ? "화면 숨기기" : "화면에 띄우기"}</button>
                  <a href={studentLink} target="_blank" rel="noreferrer" className="px-4 py-2.5 text-sm font-bold rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm transition-all active:scale-95">새 창으로 열기</a>
                </div>
              </div>
              
              <div className="flex flex-col items-center justify-center p-10 bg-gray-50 rounded-3xl border border-gray-100 mb-8">
                <div className="bg-white p-5 rounded-3xl shadow-md border border-gray-100 mb-6 transition-transform hover:scale-105">
                  <QRCode value={studentLink} size={220} className="w-full max-w-[220px] h-auto" />
                </div>
                <p className="text-base text-gray-600 font-bold text-center leading-relaxed">
                  학생들이 스마트폰 카메라로 QR코드를 스캔하면<br/>즉시 이 방의 투표 화면으로 이동합니다.
                </p>
              </div>

              <div className="space-y-4">
                <label className="text-sm font-bold text-gray-700">접속 링크 (URL)</label>
                {!showLink ? (
                  <div className="w-full text-base font-medium text-gray-500 bg-gray-100 border border-gray-200 rounded-2xl px-5 py-4 text-center cursor-not-allowed">
                    보안을 위해 주소가 숨겨져 있습니다. [화면에 띄우기]를 클릭하세요.
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row gap-3">
                    <input 
                      value={studentLink} 
                      readOnly 
                      className="flex-1 text-base font-medium border-2 border-indigo-100 bg-indigo-50/50 text-indigo-900 rounded-2xl px-5 py-4 focus:outline-none focus:border-indigo-400 focus:bg-white transition-colors" 
                      onClick={(e) => e.currentTarget.select()} 
                    />
                    <button onClick={copyStudentLink} className="py-4 px-8 text-base font-bold rounded-2xl bg-indigo-600 text-white shadow-md hover:bg-indigo-700 hover:shadow-lg transition-all active:scale-95 whitespace-nowrap">
                      주소 복사하기
                    </button>
                  </div>
                )}
                {saveHint === "학생용 링크를 복사했어요." && (
                  <p className="text-sm text-emerald-600 font-bold text-right mt-2">{saveHint}</p>
                )}
              </div>
            </div>
          </div>
        )}

      </main>
    </div>
  );
}

/* ========= Student View ========= */
function StudentView(props: StudentViewProps) {
  const {
    desc, options, voteLimit, anonymous,
    visibilityMode, authMode, deadlineAt, isVisible,
    submitVote, totalVotes, graphData, isClosed, isWorking,
  } = props;

  const [voterName, setVoterName] = useState("");
  const [picked, setSelected] = useState<string[]>([]);
  // 고르는 사이 선생님이 보기를 지우거나 표 수를 줄였을 수 있다
  const selected = picked.filter((id) => options.some((o) => o.id === id)).slice(0, voteLimit);
  const needName = !anonymous || authMode === "roster";
  const [submitted, setSubmitted] = useState(false);
  
  const onSubmit = async () => { 
    if (needName && !voterName.trim()) { alert("이름/번호를 입력하세요."); return; }
    if (selected.length === 0) { alert("선택한 보기가 없습니다."); return; }
    const success = await submitVote(voterName, selected);
    if (success) {
      setSubmitted(true); 
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <main className="max-w-3xl mx-auto px-4 py-6 md:py-10 space-y-6 md:space-y-8 font-sans">
      <div className="bg-white rounded-[2rem] shadow-sm border border-gray-100 p-6 sm:p-8">
        <div className="text-sm font-extrabold text-indigo-600 mb-3 tracking-wide">안내사항</div>
        <div className="text-lg sm:text-xl whitespace-pre-wrap text-gray-800 leading-relaxed font-medium">{desc === DEFAULT_DESC ? "아래 보기에서 골라 투표해 주세요." : desc}</div>
      </div>

      <div className="bg-white rounded-[2rem] shadow-sm border border-gray-100 p-6 sm:p-8">
        {isClosed && (
          <div className="mb-6 p-5 rounded-2xl bg-rose-50 text-rose-700 text-base border border-rose-100 font-bold text-center flex flex-col items-center gap-2">
            <svg fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-8 h-8 text-rose-500">
              <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
            </svg>
            투표가 마감되어 더 이상 제출할 수 없습니다.
          </div>
        )}

        {submitted && (
          <div className="mb-8 p-6 bg-emerald-50 border-2 border-emerald-100 rounded-2xl text-center flex flex-col items-center gap-3 animate-fadeIn">
            <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mb-1">
              <svg fill="none" viewBox="0 0 24 24" strokeWidth={3} stroke="currentColor" className="w-8 h-8">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
              </svg>
            </div>
            <p className="text-xl font-extrabold text-emerald-800">투표가 성공적으로 제출되었습니다!</p>
            <p className="text-emerald-600 font-medium">참여해 주셔서 감사합니다.</p>
          </div>
        )}

        {needName && !submitted && (
          <div className="mb-8">
            <label className="flex flex-col sm:flex-row sm:items-end gap-2 text-base font-extrabold text-gray-800 mb-3">
              이름 또는 번호
              {anonymous && authMode === 'roster' && (
                <span className="text-sm font-bold text-rose-500 bg-rose-50 px-2 py-0.5 rounded">익명투표: 본인 확인용으로만 쓰입니다</span>
              )}
            </label>
            <input
              value={voterName}
              maxLength={NAME_MAX}
              aria-label="이름 또는 번호"
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setVoterName(e.target.value)}
              placeholder={authMode === 'roster' ? "선생님이 지정하신 정확한 이름(번호) 입력" : "여기에 입력하세요"}
              className="w-full border-2 border-gray-200 rounded-2xl px-5 py-4 text-lg font-medium outline-none focus:ring-4 focus:ring-indigo-100 focus:border-indigo-500 transition-all bg-gray-50 focus:bg-white placeholder-gray-400"
              disabled={isClosed || isWorking}
            />
          </div>
        )}

        {!submitted && (
          <>
            <div className="mb-4 flex items-center justify-between">
              <label className="text-base font-extrabold text-gray-800 flex items-center gap-2">
                항목 선택 
                <span className="text-sm font-bold text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-lg">({selected.length}/{voteLimit})</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {options.map((o: Option) => {
                const checked = selected.includes(o.id);
                const disabled = isClosed || isWorking || (!checked && selected.length >= voteLimit);
                return (
                  <button
                    key={o.id}
                    onClick={() =>
                      setSelected(checked ? selected.filter((x) => x !== o.id) : [...selected, o.id])
                    }
                    className={`group relative flex items-center justify-between p-5 md:p-6 rounded-2xl border-2 transition-all duration-300 text-left w-full
                      ${checked 
                        ? "bg-indigo-50 border-indigo-500 shadow-[0_4px_20px_-4px_rgba(99,102,241,0.2)] transform scale-[1.02]" 
                        : "bg-white border-gray-200 hover:border-indigo-300 hover:bg-gray-50"} 
                      ${disabled && !checked ? "opacity-50 cursor-not-allowed bg-gray-50" : ""}
                    `}
                    disabled={disabled}
                  >
                    <span className={`font-bold text-lg sm:text-xl pr-8 ${checked ? "text-indigo-900" : "text-gray-800"}`}>
                      {o.label}
                    </span>
                    
                    <div className={`w-7 h-7 shrink-0 rounded-full border-2 flex items-center justify-center transition-colors duration-300
                      ${checked ? "bg-indigo-600 border-indigo-600 text-white" : "border-gray-300 group-hover:border-indigo-400"}
                    `}>
                      {checked && (
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="mt-10 flex justify-center">
              <button
                onClick={onSubmit}
                className={`w-full sm:w-auto min-w-[200px] px-10 py-4 rounded-2xl font-bold text-lg text-white shadow-lg transition-all duration-300
                  ${(isClosed || isWorking) ? "bg-gray-400 opacity-50 cursor-not-allowed shadow-none" : "bg-[#10B981] hover:bg-[#059669] hover:shadow-xl active:scale-95"}
                `}
                disabled={isClosed || isWorking}
              >
                투표 제출하기
              </button>
            </div>
          </>
        )}
      </div>

      <div className="bg-white rounded-[2rem] shadow-sm border border-gray-100 p-6 sm:p-8">
        <div className="flex items-center justify-between mb-8">
          <h2 className="text-xl font-extrabold text-gray-800">현재 결과</h2>
          {isVisible && <div className="text-sm font-bold px-4 py-2 bg-gray-100 rounded-xl text-gray-600">총 {totalVotes}표</div>}
        </div>
        
        <div className="w-full h-[280px] sm:h-[350px]">
          {isVisible ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={graphData} margin={{ top: 25, right: 10, bottom: 20, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.3} vertical={false} />
                <XAxis
                  dataKey="name"
                  interval={0}
                  angle={0}
                  tick={{ fontSize: 13, fill: '#4B5563', fontFamily: "Inter, system-ui, sans-serif", fontWeight: 600 }}
                  axisLine={false}
                  tickLine={false}
                  dy={15}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 13, fill: '#9CA3AF', fontFamily: "Inter, system-ui, sans-serif", fontWeight: 500 }}
                  axisLine={false}
                  tickLine={false}
                  width={30}
                />
                <Tooltip 
                  formatter={(v: number) => [`${v} 표`, '득표수']} 
                  cursor={{fill: '#F3F4F6', opacity: 0.6}}
                  contentStyle={{ borderRadius: '16px', border: 'none', boxShadow: '0 10px 25px -5px rgb(0 0 0 / 0.1)', padding: '12px 16px', fontWeight: 'bold' }} 
                />
                <Bar
                  dataKey="votes"
                  radius={[8, 8, 0, 0]}
                  barSize={48}
                  isAnimationActive
                  animationDuration={800}
                  animationEasing="ease-out"
                >
                  {graphData.map((d: GraphDatum) => (
                    <Cell key={d._i} fill={COLORS[d._i % COLORS.length]} />
                  ))}
                  <LabelList
                    dataKey="votes"
                    position="top"
                    style={{ fontSize: 16, fill: '#1F2937', fontWeight: 800, fontFamily: "Inter, system-ui, sans-serif" }}
                    dy={-5}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-gray-500 bg-gray-50 rounded-3xl border-2 border-dashed border-gray-200 p-6 text-center">
              {visibilityMode === "deadline" && deadlineAt ? (
                <>
                  <div className="w-16 h-16 bg-white shadow-sm rounded-2xl flex items-center justify-center mb-4">
                    <svg className="w-8 h-8 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                  </div>
                  <div className="font-extrabold text-lg text-gray-700">결과는 마감 후 공개됩니다</div>
                  <div className="mt-3 text-sm font-bold text-gray-500 bg-white border border-gray-200 inline-flex px-4 py-2 rounded-xl shadow-sm">
                    공개 예정: {new Date(deadlineAt).toLocaleString()}
                  </div>
                </>
              ) : (
                <>
                  <div className="w-16 h-16 bg-white shadow-sm rounded-2xl flex items-center justify-center mb-4">
                    <svg className="w-8 h-8 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                    </svg>
                  </div>
                  <div className="font-extrabold text-lg text-gray-700">현재 결과 비공개 상태입니다</div>
                  <p className="mt-2 text-sm font-medium text-gray-500">선생님(관리자) 설정에 의해 숨겨져 있습니다.</p>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
