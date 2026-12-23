import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { equalTo, onValue, orderByChild, query, ref } from "firebase/database";
import type { User } from "firebase/auth";
import { db, isTeacher, signInStudent, signInTeacher, signOutTeacher, watchUser } from "./firebase";
import {
  castVote, choicesOf, clearVotes, createPoll, deadlinePassed, defaultPoll, deletePollData, exportPoll,
  importPoll, isPollClosed, isResultOpen, patchPoll, removeVoterData, resetPoll, rosterNames,
  saveRoster, tally, uuid,
} from "./store";
import type { Option, Poll, RawBallot, Roster, Voter } from "./store";
import { saveNow, track } from "./saving";
import { Stamp } from "./ui";
import { PollList, PollRoom } from "./views/AdminView";
import type { Tab, VoterRow } from "./views/AdminView";
import { QrScreen, RevealScreen } from "./views/ScreenViews";
import { StudentView } from "./views/StudentView";
import type { Receipt } from "./views/StudentView";

/* ========= Types & utils ========= */
const getView = (): "admin" | "student" =>
  location.hash === "#student" ? "student" : "admin";

const getPidFromURL = (): string => {
  const pid = new URL(location.href).searchParams.get("pid") || "";
  return /^[a-z0-9]{4,20}$/.test(pid) ? pid : "";
};

/** 이 탭에서 투표를 마쳤다는 표시. 새로고침해도 완료 화면이 남고, 탭을 닫으면 사라진다. */
const receiptStore = {
  read(pid: string): Receipt | null {
    try { return JSON.parse(sessionStorage.getItem(`vote_done_${pid}`) || "null"); } catch { return null; }
  },
  write(pid: string, receipt: Receipt | null) {
    try {
      if (receipt) sessionStorage.setItem(`vote_done_${pid}`, JSON.stringify(receipt));
      else sessionStorage.removeItem(`vote_done_${pid}`);
    } catch { /* 저장소를 막아 둔 브라우저에서는 새로고침하면 투표용지가 다시 보인다 */ }
  },
};

function CenterMessage({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen grid place-items-center text-lg px-6 text-center leading-relaxed">{children}</div>;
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
    <main className="min-h-screen grid place-items-center px-4 py-10">
      <div className="paper w-full max-w-sm">
        <div className="px-6 py-9 text-center border-b-2 border-ink">
          <Stamp className="w-20 h-20 mx-auto text-stamp -rotate-[9deg]" />
          <h1 className="font-title text-4xl font-bold mt-5">우리의 선택</h1>
          <p className="mt-2 text-lg text-muted">교실 투표</p>
        </div>
        <div className="px-6 py-6">
          <button onClick={login} disabled={busy} className="btn-primary w-full min-h-[54px] text-lg">
            {busy ? "로그인 중…" : "Google 계정으로 로그인"}
          </button>
          {error && <p role="alert" className="mt-4 border-l-4 border-stamp pl-3 font-medium">{error}</p>}
          <p className="mt-5 text-muted leading-relaxed">선생님만 로그인합니다. 학생은 선생님이 보여 주는 QR 코드나 링크로 들어오세요.</p>
        </div>
      </div>
    </main>
  );
}

/* ========= App ========= */
export default function App() {
  const [viewMode, setViewMode] = useState<"admin" | "student">(getView());
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [authError, setAuthError] = useState(false);
  const [screen, setScreen] = useState<"" | "qr" | "reveal">("");
  const [tab, setTab] = useState<Tab>("settings");
  const [isWorking, setIsWorking] = useState(false);
  const [saveHint, setSaveHint] = useState("");
  const [notice, setNotice] = useState("");
  const [connected, setConnected] = useState(true);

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
  useEffect(() => onValue(ref(db, ".info/connected"), (s) => setConnected(!!s.val())), []);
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
  const openPoll = useCallback((pid: string, replace = false) => {
    setPollId(pid);
    setScreen("");
    setTab("settings");
    const u = new URL(location.href);
    if (pid) u.searchParams.set("pid", pid);
    else u.searchParams.delete("pid");
    if (replace) history.replaceState({}, "", u.toString());
    else history.pushState({}, "", u.toString());
  }, []);
  useEffect(() => {
    const onBack = () => { setPollId(getPidFromURL()); setScreen(""); };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, []);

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
    openPoll("", true);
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
  const isVisibleAdmin = poll?.visibilityMode === "hidden" || poll?.visibilityMode === "announced" || isVisibleStudent;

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
  const voterRows: VoterRow[] = useMemo(() => {
    const label = (id: string) => poll?.options?.[id]?.label ?? "(삭제된 보기)";
    return Object.entries(voters)
      .map(([key, v]) => ({
        key, name: v.name || "익명 투표자", at: v.at, bid: v.bid,
        choices: v.bid ? choicesOf(ballots[v.bid]).map(label) : [],
      }))
      .sort((a, b) => a.at - b.at);
  }, [voters, ballots, poll]);

  /* ---------- 투표를 마친 학생 ---------- */
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const saveReceipt = useCallback((r: Receipt | null) => { receiptStore.write(pollId, r); setReceipt(r); }, [pollId]);
  useEffect(() => { setReceipt(isAdmin || !pollId ? null : receiptStore.read(pollId)); }, [isAdmin, pollId]);
  const receiptKey = receipt?.key;
  useEffect(() => {
    if (!receiptKey || !uid) return;
    // 선생님이 표를 지우면 완료 화면을 풀어 다시 투표할 수 있게 한다
    return onValue(ref(db, `voters/${pollId}/${receiptKey}/at`), (s) => { if (!s.exists()) saveReceipt(null); }, console.error);
  }, [receiptKey, pollId, uid, saveReceipt]);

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
    track(patchPoll(pollId, fields)).catch((e) => { console.error(e); alert("저장하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요."); });
  };

  const copyStudentLink = () => {
    navigator.clipboard.writeText(studentLink).then(
      () => hint("학생용 링크를 복사했어요."),
      () => alert("복사하지 못했습니다. 주소를 직접 선택해 복사해 주세요.")
    );
  };


  const createNewPoll = () =>
    run(async () => { const pid = await createPoll(uid); setNotice(""); openPoll(pid); }, "", "새 투표를 만들지 못했습니다.");

  const deletePoll = async (pid: string) => {
    if (!confirm("정말 이 투표를 완전히 삭제하시겠습니까?\n(데이터 복구 불가)")) return;
    await run(() => deletePollData(pid), "투표를 삭제했어요.", "투표를 삭제하지 못했습니다.");
  };

  const togglePollStatus = async (pid: string, target: Poll) => {
    const count = pid === pollId ? votedCount : counts[pid] ?? 0;
    if (!isPollClosed(target, count, now)) {
      await run(() => patchPoll(pid, { manualClosed: true }), "투표를 마감했어요.", "마감하지 못했습니다.");
      return;
    }
    // 시각이나 인원수로 마감된 방은 그 조건도 풀어야 다시 열린다
    const fields: Record<string, unknown> = { manualClosed: false, announced: false };
    const cleared: string[] = [];
    if (deadlinePassed(target, now)) { fields.deadlineAt = null; cleared.push("마감 시각"); }
    if ((target.expectedVoters ?? 0) > 0 && count >= (target.expectedVoters ?? 0)) { fields.expectedVoters = 0; cleared.push("자동마감 인원"); }
    await run(() => patchPoll(pid, fields), `투표를 다시 열었어요.${cleared.length ? ` (${cleared.join(", ")} 해제)` : ""}`, "다시 열지 못했습니다.");
  };

  const announce = async () => {
    if (!poll) return;
    if (votedCount === 0) { alert("아직 투표한 사람이 없습니다."); return; }
    if (!isClosed && !confirm("아직 투표 중입니다. 투표를 마감하고 결과를 발표할까요?")) return;
    // 인원이나 시각으로 마감된 투표도 확실히 닫아, 발표한 뒤 표를 지우거나 설정을 바꿔도 다시 열리지 않게 한다
    if (!poll.manualClosed) {
      if (!(await run(() => patchPoll(pollId, { manualClosed: true }), "", "마감하지 못했습니다."))) return;
    }
    setScreen("reveal");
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
    track(saveRoster(pollId, text.split(/[\n,]+/))).then(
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

  const submitVote = async (name: string, ids: string[]): Promise<string> => {
    if (!poll) return "투표를 불러오지 못했습니다. 새로고침해 주세요.";
    setIsWorking(true);
    try {
      const { result, key } = await castVote(pollId, poll, uid, name, ids);
      if (result === "ok") {
        saveReceipt({ key, name: poll.anonymous ? "" : name.trim() });
        return "";
      }
      if (result === "not-in-roster") return "명단에 없는 이름(번호)입니다. 선생님이 정한 그대로 적었는지 확인해 주세요.";
      if (result === "already") return poll.anonymous && poll.authMode !== "roster"
        ? "이 기기에서 이미 투표했습니다."
        : "이 이름(번호)으로 이미 투표했습니다. 이번 표는 저장되지 않았습니다.\n투표한 적이 없다면 선생님께 말씀드리세요.";
      return "투표가 마감되었거나 설정이 바뀌어 저장되지 않았습니다. 화면을 확인하고 다시 넣어 주세요.";
    } catch (e) {
      console.error(e);
      return "표를 저장하지 못했습니다. 인터넷 연결을 확인하고 다시 넣어 주세요.";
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
  /** 예: 우리의선택_급식 투표_2026-12-23_2145 */
  const fileName = (ext: string) => {
    const [day, time] = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().split("T");
    const name = (poll?.title ?? "").replace(/[\\/:*?"<>|\s]+/g, " ").trim().slice(0, 40);
    return `우리의선택_${name || "투표"}_${day}_${time.slice(0, 5).replace(":", "")}.${ext}`;
  };

  const saveJSON = () => {
    if (!poll) return;
    download(fileName("json"), JSON.stringify(exportPoll(pollId, poll, roster, voters, ballots), null, 2), "application/json");
    hint("파일로 내보냈어요.");
  };

  const saveCSV = () => {
    const cell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const rows = [["보기", "득표수"], ...options.map((o) => [o.label, String(o.votes)])];
    // 맨 앞의 BOM이 있어야 엑셀에서 한글이 깨지지 않는다
    download(fileName("csv"), "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n"), "text/csv");
    hint("엑셀 파일로 저장했어요.");
  };

  const IMPORT_FAILED = "불러오지 못했어요. 이 앱에서 내보낸 파일인지 확인하세요.";
  /** 투표 목록에서 불러오면 새 투표로 만든다. 이미 있는 투표는 건드리지 않는다. */
  const importAsNew = async (file: File) => {
    await run(async () => {
      const data = JSON.parse(await file.text());
      const pid = await createPoll(uid);
      try {
        await importPoll(pid, defaultPoll(uid), data);
      } catch (e) {
        await deletePollData(pid);
        throw e;
      }
      setNotice("");
      openPoll(pid);
    }, "파일 내용으로 새 투표를 만들었어요.", IMPORT_FAILED);
  };
  const loadFile = async (file: File) => {
    if (!poll) return;
    if (!confirm("현재 방의 설정, 명단, 투표 결과를 파일 내용으로 바꿀까요?")) return;
    await run(async () => importPoll(pollId, poll, JSON.parse(await file.text())), "파일에서 불러왔어요.", IMPORT_FAILED);
  };

  /* ---------- 화면 ---------- */
  if (authError && !isAdmin) return <CenterMessage>접속하지 못했습니다. 인터넷 연결을 확인하고 새로고침해 주세요.</CenterMessage>;
  if (user === undefined || (!isAdmin && !user)) return <CenterMessage>불러오는 중입니다…</CenterMessage>;
  if (isAdmin && !teacher) return <TeacherLogin />;
  if (!isAdmin && pollId && poll === undefined) return <CenterMessage>불러오는 중입니다…</CenterMessage>;
  if (!isAdmin && !poll?.ownerUid) {
    return <CenterMessage>없거나 지금은 쓸 수 없는 투표입니다.<br />선생님께 새 QR 코드나 링크를 받아 다시 들어와 주세요.</CenterMessage>;
  }

  if (!isAdmin && poll) {
    return (
      <StudentView
        key={pollId}
        {...{ poll, options, isClosed, isVisible: isVisibleStudent, isWorking, receipt, submitVote }}
        onNextPerson={() => saveReceipt(null)}
      />
    );
  }

  if (poll && isOwner && screen === "qr") {
    return <QrScreen {...{ poll, votedCount, isClosed, studentLink }} onClose={() => setScreen("")} />;
  }
  if (poll && isOwner && screen === "reveal") {
    return <RevealScreen {...{ poll, options }} onFinish={() => { if (!poll.announced) patch({ announced: true }); }} onClose={() => setScreen("")} />;
  }

  return (
    <div className="min-h-screen">
      <header className="bg-white border-b border-ink/30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <span className="flex items-center gap-2.5 font-title font-bold text-xl"><Stamp className="w-7 h-7 text-stamp -rotate-[9deg]" />우리의 선택</span>
          <span className="flex items-center gap-3 min-w-0">
            <span className="hidden sm:block text-sm text-muted truncate">{user?.email}</span>
            <button onClick={async () => { await Promise.race([saveNow(), new Promise((done) => setTimeout(done, 3000))]); openPoll(""); await signOutTeacher(); }} className="btn-text">로그아웃</button>
          </span>
        </div>
      </header>
      {saveHint && <p role="status" className="fixed top-16 left-1/2 -translate-x-1/2 z-20 bg-ink text-white font-semibold px-5 py-3 max-w-[90vw]">{saveHint}</p>}
      {!pollId ? (
        <PollList
          {...{ allPolls, counts, now, notice, isWorking }}
          onOpen={(pid) => { setNotice(""); openPoll(pid); }}
          onCreate={createNewPoll} onImport={importAsNew} onToggle={togglePollStatus} onDelete={deletePoll}
        />
      ) : poll && isOwner ? (
        <PollRoom
          key={pollId}
          {...{
            pid: pollId, tab, setTab, poll, options, roster: rosterNames(roster), voterRows, votedCount,
            isClosed, isVisible: isVisibleAdmin, isWorking, connected, studentLink,
            patch, addOption, removeOption, saveRosterText, emptyVotes, removeVoter, saveJSON, saveCSV, loadFile,
          }}
          resetAll={resetAllToDefaults} copyLink={copyStudentLink}
          onBack={() => openPoll("")} onToggle={() => togglePollStatus(pollId, poll)} onAnnounce={announce} onBigQr={() => setScreen("qr")}
        />
      ) : <p className="text-center py-20 text-lg">불러오는 중입니다…</p>}
    </div>
  );
}
