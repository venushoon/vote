import React, { useEffect, useRef, useState } from "react";
import QRCode from "react-qr-code";
import { hasUnsaved, resetSaveState, saveNow, useSaveState } from "../saving";
import { DEFAULT_DESC, isPollClosed } from "../store";
import type { AuthMode, Option, Poll, Visibility, VoteLimit } from "../store";
import { Choice, DraftInput, DraftTextarea, Results } from "../ui";

export type VoterRow = { key: string; name: string; at: number; bid?: string; choices: string[] };

const Status = ({ closed }: { closed: boolean }) => (
  <span className={`inline-block shrink-0 rounded-sm px-2 py-0.5 text-sm font-semibold ${closed ? "bg-ink text-white" : "bg-white text-pen border border-pen"}`}>{closed ? "마감됨" : "투표 중"}</span>
);

/** datetime-local 입력칸에 넣을 현지 시각 */
const toLocalInput = (t: number | null): string =>
  t ? new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";

/* ========= 투표 목록 ========= */
export function PollList({ allPolls, counts, now, notice, isWorking, onOpen, onCreate, onImport, onToggle, onDelete }: {
  allPolls: Record<string, Poll>; counts: Record<string, number>; now: number; notice: string; isWorking: boolean;
  onOpen: (pid: string) => void; onCreate: () => void; onImport: (file: File) => void; onToggle: (pid: string, poll: Poll) => void; onDelete: (pid: string) => void;
}) {
  const polls = Object.entries(allPolls).sort(([, a], [, b]) => (b.createdAt || 0) - (a.createdAt || 0));
  return (
    <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <h1 className="font-title text-3xl font-bold">투표 목록</h1>
        <div className="flex flex-wrap gap-2">
          <FileButton onFile={onImport} disabled={isWorking} className="btn-plain" />
          <button onClick={onCreate} disabled={isWorking} className="btn-primary">새 투표 만들기</button>
        </div>
      </div>
      {notice && <p role="status" className="mb-5 bg-white border-l-4 border-ink px-4 py-3">{notice}</p>}
      {polls.length === 0 ? (
        <p className="border-2 border-dashed border-ink/40 text-center px-6 py-14 text-lg">아직 만든 투표가 없습니다.<br />"새 투표 만들기"를 누르면 투표용지를 바로 꾸밀 수 있습니다.</p>
      ) : (
        <ul className="paper divide-y divide-rule">
          {polls.map(([pid, p]) => {
            const count = counts[pid] ?? 0;
            const closed = isPollClosed(p, count, now);
            return (
              <li key={pid} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 sm:px-5 py-4">
                <button onClick={() => onOpen(pid)} className="flex-1 min-w-[220px] text-left group">
                  <span className="flex items-center gap-3">
                    <span className="text-lg font-bold group-hover:underline underline-offset-4">{p.title || "제목 없음"}</span>
                    <Status closed={closed} />
                  </span>
                  <span className="block text-muted mt-1">{count}명 투표, {new Date(p.createdAt).toLocaleDateString("ko-KR", { dateStyle: "long" })}에 만듦</span>
                </button>
                <div className="flex items-center gap-2">
                  <button onClick={() => onOpen(pid)} className="btn-plain">열기</button>
                  <button onClick={() => onToggle(pid, p)} disabled={isWorking} className="btn-text">{closed ? "다시 열기" : "마감"}</button>
                  <button onClick={() => onDelete(pid)} disabled={isWorking} className="btn-text">삭제</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

/* ========= 저장 막대 ========= */
function SaveBar({ connected, updatedAt }: { connected: boolean; updatedAt?: number }) {
  const { status, savedAt } = useSaveState();
  const [justSaved, setJustSaved] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  // 저장 중에도 버튼을 막지 않는다. 입력칸에서 바로 누르면 칸을 벗어나며 저장이 먼저 시작되어 클릭이 사라진다
  const save = async () => {
    const ok = await saveNow();
    clearTimeout(timer.current);
    setJustSaved(ok);
    if (ok) timer.current = setTimeout(() => setJustSaved(false), 2500);
  };
  const last = savedAt ?? updatedAt;
  const time = last ? new Date(last).toLocaleString("ko-KR", { ...(savedAt ? {} : { month: "numeric", day: "numeric" }), hour: "numeric", minute: "2-digit" }) : "";
  const message = {
    dirty: "아직 저장하지 않은 내용이 있습니다",
    saving: connected ? "저장하는 중입니다…" : "인터넷이 끊겨 저장을 기다리는 중입니다",
    failed: "저장하지 못했습니다. 바꾼 내용을 다시 입력해 주세요",
    saved: `모두 저장되었습니다${time ? ` (${time})` : ""}`,
  }[status];
  const done = justSaved && status === "saved";
  return (
    <div className="sticky bottom-0 z-10 mt-8 -mx-4 sm:mx-0 bg-ink text-white px-4 sm:px-5 py-3 flex items-center justify-between gap-4">
      <p role="status" className="min-w-0 leading-snug">{message}</p>
      <button onClick={save} aria-busy={status === "saving"} className="btn bg-white text-ink hover:bg-desk min-w-[112px] shrink-0 focus-visible:outline-white">
        {status === "saving" ? "저장 중…" : done ? "저장했습니다" : "저장"}
      </button>
    </div>
  );
}

/* ========= 방 하나 ========= */
export type Tab = "settings" | "results" | "voters" | "link";
const TABS: Array<[Tab, string]> = [["settings", "투표용지와 설정"], ["results", "결과"], ["voters", "투표한 사람"], ["link", "QR 코드와 링크"]];

type RoomProps = {
  tab: Tab; setTab: (tab: Tab) => void;
  pid: string; poll: Poll; options: Option[]; roster: string[]; voterRows: VoterRow[]; votedCount: number;
  isClosed: boolean; isVisible: boolean; isWorking: boolean; connected: boolean; studentLink: string;
  patch: (fields: Record<string, unknown>) => void;
  addOption: () => void; removeOption: (o: Option) => void; saveRosterText: (text: string) => void;
  onBack: () => void; onToggle: () => void; onAnnounce: () => void; onBigQr: () => void;
  emptyVotes: () => void; resetAll: () => void; removeVoter: (row: VoterRow) => void;
  copyLink: () => void; saveJSON: () => void; saveCSV: () => void; loadFile: (file: File) => void;
};

export function PollRoom(props: RoomProps) {
  const { pid, tab, setTab, poll, votedCount, isClosed, isWorking, onBack, onToggle, onAnnounce } = props;
  const expected = poll.expectedVoters ?? 0;

  useEffect(resetSaveState, []);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (hasUnsaved()) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  return (
    <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="font-title text-3xl font-bold leading-snug">{poll.title || "제목 없음"}</h1>
          <p className="flex items-center gap-3 mt-2"><Status closed={isClosed} /><span>{expected > 0 ? `${expected}명 가운데 ` : ""}<strong>{votedCount}명</strong> 투표</span></p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={onBack} className="btn-text">투표 목록</button>
          <button onClick={onToggle} disabled={isWorking} className="btn-plain">{isClosed ? "투표 다시 열기" : "투표 마감하기"}</button>
          <button onClick={onAnnounce} disabled={isWorking} className="btn-primary">결과 발표</button>
        </div>
      </div>

      <nav aria-label="투표 관리" className="mt-6 flex overflow-x-auto border-b-2 border-ink">
        {TABS.map(([id, text]) => (
          <button key={id} onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined}
            className={`min-h-[48px] px-4 sm:px-5 whitespace-nowrap font-semibold focus-visible:outline-offset-[-3px] ${tab === id ? "bg-ink text-white" : "hover:bg-white/60"}`}>{text}</button>
        ))}
      </nav>

      <div className="pt-7">
        {tab === "settings" && <Settings key={pid} {...props} />}
        {tab === "results" && <ResultsTab {...props} />}
        {tab === "voters" && <Voters {...props} />}
        {tab === "link" && <LinkTab {...props} />}
      </div>
    </main>
  );
}

/** 파일 고르기 버튼. 같은 파일을 다시 골라도 불러온다. */
function FileButton({ onFile, disabled, className }: { onFile: (file: File) => void; disabled?: boolean; className: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button onClick={() => ref.current?.click()} disabled={disabled} className={className}>파일에서 불러오기</button>
      <input ref={ref} type="file" accept="application/json,.json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} />
    </>
  );
}

function Settings({ poll, options, roster, votedCount, isWorking, connected, patch, addOption, removeOption, saveRosterText, emptyVotes, resetAll, loadFile, saveJSON }: RoomProps) {
  const visibility: Visibility = poll.visibilityMode ?? "always";
  const auth: AuthMode = poll.authMode ?? "open";
  // 투표가 시작된 뒤 참여 방식을 바꾸면 같은 학생이 두 번 투표할 수 있다
  const locked = votedCount > 0;
  return (
    <>
      <div className="grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-8 lg:gap-12 items-start">
        <section aria-label="투표용지">
          <p className="text-muted mb-3">학생이 받을 투표용지입니다. 글자를 눌러 바로 고치세요.</p>
          <div className="paper">
            <div className="p-4 sm:p-5 border-b-2 border-ink">
              <DraftInput value={poll.title} onCommit={(v) => patch({ title: v })} delay={600} maxLength={200} aria-label="제목" placeholder="투표 제목"
                className="w-full text-center font-title text-2xl sm:text-3xl font-bold bg-transparent rounded-md border border-transparent hover:border-rule focus:border-pen px-2 py-1.5" />
              <DraftTextarea value={poll.desc === DEFAULT_DESC ? "" : poll.desc ?? ""} onCommit={(v) => patch({ desc: v })} delay={600} maxLength={2000} rows={2} aria-label="안내문"
                placeholder="안내문을 적어 주세요. 예) 체험학습 장소를 골라요"
                className="w-full mt-2 text-center bg-transparent rounded-md border border-transparent hover:border-rule focus:border-pen px-2 py-1.5 resize-none [field-sizing:content] placeholder:text-muted/70" />
            </div>
            <ol>
              {options.map((o, i) => (
                <li key={o.id} className="flex items-stretch border-b border-ink">
                  <span className="w-12 shrink-0 grid place-items-center border-r border-ink font-title text-xl font-bold">{i + 1}</span>
                  <DraftInput value={o.label} onCommit={(v) => patch({ [`options/${o.id}/label`]: v })} delay={600} maxLength={200} aria-label={`보기 ${i + 1} 이름`} placeholder={`보기 ${i + 1}`}
                    className="flex-1 min-w-0 min-h-[60px] px-4 text-lg font-semibold bg-transparent hover:bg-desk/30 focus:bg-desk/30 focus-visible:outline-offset-[-4px]" />
                  <button onClick={() => removeOption(o)} disabled={isWorking} aria-label={`보기 ${i + 1} 삭제`} className="btn-text shrink-0 px-4">삭제</button>
                </li>
              ))}
            </ol>
            <button onClick={addOption} disabled={isWorking} className="w-full min-h-[56px] font-semibold text-pen hover:bg-desk/40 focus-visible:outline-offset-[-4px]">보기 추가</button>
          </div>
        </section>

        <section aria-label="투표 설정" className="space-y-7">
          <Choice<VoteLimit> label="고를 수 있는 개수" value={poll.voteLimit ?? 1} items={[[1, "1개"], [2, "2개까지"]]} onPick={(v) => patch({ voteLimit: v })} />
          <Choice<string> label="이름 공개" value={poll.anonymous ? "anon" : "named"} items={[["named", "기명 투표"], ["anon", "익명 투표"]]} disabled={locked}
            onPick={(v) => patch({ anonymous: v === "anon" })}
            help={poll.anonymous ? "누가 무엇을 골랐는지 선생님도 볼 수 없습니다." : "누가 무엇을 골랐는지 선생님만 볼 수 있습니다."} />
          <div>
            <Choice<AuthMode> label="투표할 수 있는 사람" value={auth} items={[["open", "링크를 받은 누구나"], ["roster", "명단에 있는 사람만"]]} disabled={locked} onPick={(v) => patch({ authMode: v })} />
            {locked && <p className="text-sm mt-2 font-medium">이미 투표한 사람이 있어 이름 공개와 투표할 사람은 바꿀 수 없습니다. 바꾸려면 아래 "투표 기록 비우기"를 먼저 하세요.</p>}
            {auth === "roster" && (
              <div className="mt-4">
                <label htmlFor="roster" className="block font-semibold mb-2">학급 명단 ({roster.length}명)</label>
                <DraftTextarea id="roster" value={roster.join("\n")} onCommit={saveRosterText} rows={6} className="field" placeholder={"이름이나 번호를 한 줄에 하나씩 적으세요.\n예) 1번\n2번\n3번"} />
              </div>
            )}
          </div>
          <div>
            <Choice<Visibility> label="학생에게 결과 공개" value={visibility} items={[["announced", "발표 후 공개"], ["deadline", "마감 후 공개"], ["always", "바로 공개"], ["hidden", "공개 안 함"]]} onPick={(v) => patch({ visibilityMode: v })}
              help={{
                announced: '"결과 발표"에서 개표가 끝나면 학생 휴대폰에도 결과가 나옵니다.',
                deadline: "마감하는 순간 학생 휴대폰에 결과가 나옵니다.",
                always: "투표하는 중에도 학생이 득표를 볼 수 있습니다.",
                hidden: "학생 휴대폰에는 나오지 않습니다. 결과 발표 화면에는 나옵니다.",
              }[visibility]} />
            {visibility === "deadline" && (
              <div className="mt-4">
                <label htmlFor="deadline" className="block font-semibold mb-2">마감 시각</label>
                <DraftInput id="deadline" type="datetime-local" value={toLocalInput(poll.deadlineAt ?? null)} onCommit={(v) => patch({ deadlineAt: v ? new Date(v).getTime() : null })} className="field" />
                <p className="text-sm text-muted mt-2">이 시각에 투표가 마감되고 결과가 공개됩니다. 비워 두면 직접 마감할 때 공개됩니다.</p>
              </div>
            )}
          </div>
          <div className="flex items-center justify-between gap-4">
            <label htmlFor="expected"><span className="block font-semibold">자동 마감 인원</span><span className="text-sm text-muted">이 인원이 투표하면 마감합니다. 0이면 쓰지 않습니다.</span></label>
            <DraftInput id="expected" aria-label="자동 마감 인원" inputMode="numeric" value={String(poll.expectedVoters ?? 0)} onCommit={(v) => patch({ expectedVoters: Math.min(9999, parseInt(v.replace(/\D/g, "") || "0", 10)) })} className="field !w-24 text-right font-semibold" />
          </div>
          <div className="border-t border-ink/30 pt-5">
            <h2 className="font-semibold">백업 파일</h2>
            <p className="text-sm text-muted mt-1 mb-3">설정, 명단, 투표 기록을 모두 담습니다. 불러오면 이 투표의 내용이 파일 내용으로 바뀝니다.</p>
            <div className="flex flex-wrap gap-2">
              <button onClick={saveJSON} disabled={isWorking} className="btn-plain">파일로 내보내기</button>
              <FileButton onFile={loadFile} disabled={isWorking} className="btn-plain" />
            </div>
          </div>
          <div className="border-t border-ink/30 pt-3 -ml-2 flex flex-wrap gap-x-3">
            <button onClick={emptyVotes} disabled={isWorking} className="btn-text">투표 기록 비우기</button>
            <button onClick={resetAll} disabled={isWorking} className="btn-text">처음 상태로 되돌리기</button>
          </div>
        </section>
      </div>
      <SaveBar connected={connected} updatedAt={poll.updatedAt} />
    </>
  );
}

/** 탭마다 같은 틀을 쓴다: 종이 한 장, 위에 제목과 버튼 한 줄 */
function Sheet({ title, note, actions, children }: { title: string; note?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="paper mb-12">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 sm:px-7 py-4 min-h-[76px] border-b-2 border-ink">
        <h2 className="text-xl font-bold">{title}{note && <span className="ml-3 text-base font-normal text-muted">{note}</span>}</h2>
        {actions && <div className="flex flex-wrap items-center gap-2 max-w-full">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** "발표 후 공개" 투표를 아직 발표하지 않았는지. 교실 화면에 비칠 수 있어 득표와 고른 보기를 가려 둔다. */
const beforeAnnounce = (poll: Poll, isClosed: boolean) => poll.visibilityMode === "announced" && !(poll.announced && isClosed);

function ResultsTab({ poll, options, isClosed, isVisible, saveCSV }: RoomProps) {
  const [peek, setPeek] = useState(false);
  const covered = beforeAnnounce(poll, isClosed) && !peek;
  const total = options.reduce((a, o) => a + o.votes, 0);
  return (
    <Sheet title={isClosed ? "투표 결과" : "현재 결과"} note={`총 ${total}표`} actions={<button onClick={saveCSV} className="btn-plain">엑셀로 저장</button>}>
      {covered ? (
        <div className="px-6 py-16 text-center">
          <p className="text-lg leading-relaxed">아직 발표하지 않은 결과입니다.<br />위의 "결과 발표"를 누르면 한 표씩 열어 보여 줍니다.</p>
          <button onClick={() => setPeek(true)} className="btn-text mt-4">선생님만 먼저 보기</button>
        </div>
      ) : isVisible ? <div className="px-5 sm:px-7 py-1"><Results options={options} closed={isClosed} wide /></div>
        : <p className="px-6 py-16 text-center text-lg text-muted">"마감 후 공개"로 정한 투표입니다. 마감하면 여기에 결과가 나옵니다.</p>}
    </Sheet>
  );
}

type VoterView = "name" | "choice" | "time";
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "ko", { numeric: true });

function Voters({ poll, options, roster, voterRows, isClosed, isWorking, removeVoter }: RoomProps) {
  const [picked, setView] = useState<VoterView>("name");
  const [peek, setPeek] = useState(false);
  const covered = !poll.anonymous && beforeAnnounce(poll, isClosed) && !peek;
  const view = covered && picked === "choice" ? "name" : picked;
  const [find, setFind] = useState("");
  const [removing, setRemoving] = useState(false);
  const nameless = !!poll.anonymous && poll.authMode !== "roster";
  const count = voterRows.length;

  if (count === 0 || nameless) {
    return (
      <Sheet title="투표한 사람" note={`${count}명`}>
        <p className="px-6 py-16 text-center text-lg leading-relaxed">
          {count === 0 ? <>아직 투표한 사람이 없습니다.<br />"QR 코드와 링크"를 학생에게 보여 주세요.</>
            : <>이름을 받지 않는 익명 투표라 명단이 없습니다.<br />지금까지 {count}명이 투표했습니다.</>}
        </p>
      </Sheet>
    );
  }

  const word = find.trim();
  const rows = voterRows.filter((r) => !word || r.name.includes(word));
  if (view !== "time") rows.sort(byName);
  const voted = new Set(voterRows.map((r) => r.name));
  const waiting = poll.authMode === "roster" ? roster.filter((name) => !voted.has(name)) : [];
  // 삭제된 보기에 투표한 사람도 빠뜨리지 않는다
  const labels = [...new Set([...options.map((o) => o.label), ...voterRows.flatMap((r) => r.choices)])];
  const views: Array<[VoterView, string]> = poll.anonymous || covered ? [["name", "이름순"], ["time", "투표한 순서"]] : [["name", "이름순"], ["choice", "보기별"], ["time", "투표한 순서"]];

  return (
    <Sheet title="투표한 사람" note={`${count}명`} actions={
      <>
        {count >= 10 && <input type="search" value={find} onChange={(e) => setFind(e.target.value)} aria-label="이름 찾기" placeholder="이름 찾기" className="field !w-40 !py-2 min-h-[44px]" />}
        <div role="group" aria-label="보는 방법" className="order-3 sm:order-none flex border border-ink/40 rounded-md overflow-hidden">
          {views.map(([id, text]) => (
            <button key={id} onClick={() => { setView(id); if (id === "choice") setRemoving(false); }} aria-pressed={view === id}
              className={`min-h-[42px] px-3 sm:px-4 whitespace-nowrap border-l border-ink/40 first:border-l-0 focus-visible:outline-offset-[-3px] ${view === id ? "bg-ink text-white font-semibold" : "bg-white hover:bg-desk/50"}`}>{text}</button>
          ))}
        </div>
        {!poll.anonymous && view !== "choice" && <button onClick={() => setRemoving((v) => !v)} aria-pressed={removing} className="btn-text">{removing ? "삭제 마치기" : "표 삭제하기"}</button>}
      </>
    }>
      {waiting.length > 0 && (
        <p className="px-5 sm:px-7 py-3.5 bg-desk/50 border-b border-ink leading-relaxed"><strong>아직 투표하지 않은 사람 {waiting.length}명</strong><span className="ml-3">{waiting.join(", ")}</span></p>
      )}
      {poll.anonymous && <p className="px-5 sm:px-7 py-3.5 border-b border-rule text-muted">익명 투표라 누가 무엇을 골랐는지는 선생님도 볼 수 없습니다. 한 사람의 표만 골라 지울 수도 없습니다.</p>}
      {covered && (
        <p className="px-5 sm:px-7 py-2 border-b border-rule flex flex-wrap items-center gap-x-3">발표 전이라 고른 보기는 가려 두었습니다.<button onClick={() => setPeek(true)} className="btn-text">선생님만 먼저 보기</button></p>
      )}
      {rows.length === 0 ? <p className="px-6 py-12 text-center text-lg">"{word}"와 일치하는 이름이 없습니다.</p>
        : view === "choice" ? (
          <dl>
            {labels.map((label) => {
              const people = rows.filter((r) => r.choices.includes(label));
              return (
                <div key={label} className="sm:flex border-b border-rule last:border-b-0 px-5 sm:px-7 py-4">
                  <dt className="sm:w-[28%] shrink-0 pr-5 font-bold text-lg leading-snug">{label || "(이름 없는 보기)"}<span className="ml-2 text-base font-medium text-stamp whitespace-nowrap">{people.length}명</span></dt>
                  <dd className="flex-1 min-w-0 flex flex-wrap gap-x-5 gap-y-1.5 mt-2 sm:mt-0.5">
                    {people.length ? people.map((r) => <span key={r.key} className="whitespace-nowrap">{r.name}</span>) : <span className="text-muted">없음</span>}
                  </dd>
                </div>
              );
            })}
          </dl>
        ) : (
          // 이름이 위에서 아래로 이어지도록 여러 단으로 나눈다. 60명이어도 스무 줄이면 끝난다
          <ul className={`px-5 sm:px-7 py-2 gap-x-10 [column-rule:1px_solid_#B9C8D6] ${rows.length > 6 ? "sm:columns-2" : ""} ${rows.length > 12 ? "lg:columns-3" : ""}`}>
            {rows.map((r) => (
              <li key={r.key} className="break-inside-avoid flex items-center gap-3 min-h-[40px] border-b border-rule/60">
                <span className="w-[5.5rem] shrink-0 font-bold truncate" title={r.name}>{r.name}</span>
                <span className="flex-1 min-w-0 truncate" title={covered ? undefined : r.choices.join(", ")}>{!covered && r.choices.join(", ")}</span>
                {view === "time" && !removing && <time className="shrink-0 text-sm text-muted tabular-nums">{new Date(r.at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}</time>}
                {removing && r.bid && <button onClick={() => removeVoter(r)} disabled={isWorking} aria-label={`${r.name} 표 삭제`} className="shrink-0 min-h-[36px] px-2 font-semibold text-pen underline underline-offset-4">삭제</button>}
              </li>
            ))}
          </ul>
        )}
    </Sheet>
  );
}

function LinkTab({ studentLink, copyLink, onBigQr }: RoomProps) {
  const row = "flex-1 flex flex-col justify-center px-5 sm:px-8 py-5 border-b border-rule last:border-b-0";
  return (
    <section aria-label="QR 코드와 링크" className="paper mb-12 md:flex">
      <div className="shrink-0 p-6 sm:p-8 border-b-2 md:border-b-0 md:border-r-2 border-ink">
        <QRCode value={studentLink} size={320} fgColor="#17233F" className="block w-full max-w-[320px] h-auto mx-auto" />
      </div>
      <div className="flex-1 min-w-0 flex flex-col">
        <div className={row}>
          <h2 className="text-lg font-bold">교실 화면에 띄우기</h2>
          <p className="text-muted mt-1 mb-3">학생이 휴대폰 카메라로 QR 코드를 찍으면 투표용지가 열립니다.</p>
          <button onClick={onBigQr} className="btn-primary self-start">QR 코드 크게 보기</button>
        </div>
        <div className={row}>
          <label htmlFor="student-link" className="text-lg font-bold">링크로 보내기</label>
          <div className="flex gap-2 mt-3">
            <input id="student-link" value={studentLink} readOnly onFocus={(e) => e.currentTarget.select()} className="field flex-1 min-w-0" />
            <button onClick={copyLink} className="btn-plain shrink-0">링크 복사</button>
          </div>
        </div>
        <div className={row}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="text-lg font-bold">미리 보기</h2><p className="text-muted mt-1">학생에게 보일 투표용지를 새 창에서 엽니다.</p></div>
            <a href={studentLink} target="_blank" rel="noreferrer" className="btn-plain">학생 화면 열어 보기</a>
          </div>
        </div>
      </div>
    </section>
  );
}
