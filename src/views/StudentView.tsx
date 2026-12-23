import React, { useEffect, useState } from "react";
import { DEFAULT_DESC, NAME_MAX } from "../store";
import type { Option, Poll } from "../store";
import { Results, Stamp } from "../ui";

export type Receipt = { key: string; name: string };
type Props = {
  poll: Poll;
  options: Option[];
  isClosed: boolean;
  isVisible: boolean;
  isWorking: boolean;
  receipt: Receipt | null;
  /** 성공하면 빈 문자열, 아니면 학생에게 보여 줄 안내문을 돌려준다. */
  submitVote: (name: string, ids: string[]) => Promise<string>;
  onNextPerson: () => void;
};

function ResultSection({ poll, options, isClosed, isVisible }: Pick<Props, "poll" | "options" | "isClosed" | "isVisible">) {
  const total = options.reduce((a, o) => a + o.votes, 0);
  return (
    <section className="mt-8 bg-white/60 px-5 py-5 sm:px-7">
      <div className="flex items-baseline justify-between mb-1">
        <h2 className="text-lg font-bold">{!isVisible ? "결과" : isClosed ? "투표 결과" : "현재 결과"}</h2>
        {isVisible && <span className="text-muted">총 {total}표</span>}
      </div>
      {isVisible ? <Results options={options} closed={isClosed} /> : (
        <p className="text-muted py-3">
          {poll.visibilityMode === "deadline"
            ? <>결과는 마감 후 공개됩니다.{poll.deadlineAt ? ` 공개 예정: ${new Date(poll.deadlineAt).toLocaleString("ko-KR", { dateStyle: "long", timeStyle: "short" })}` : ""}</>
            : poll.visibilityMode === "announced" ? "선생님이 결과를 발표하면 여기에 나옵니다."
            : "선생님이 결과를 공개하지 않도록 정했습니다."}
        </p>
      )}
    </section>
  );
}

/** 투표용지가 투표함으로 들어가는 그림 */
function BallotBox() {
  return (
    <svg viewBox="0 0 200 190" className="w-52 mx-auto" aria-hidden="true">
      <defs><clipPath id="above-slot"><rect x="0" y="0" width="200" height="101" /></clipPath></defs>
      <path d="M22 84h156l14 24H8z" fill="#fff" stroke="#17233F" strokeWidth="4" strokeLinejoin="round" />
      <rect x="52" y="94" width="96" height="8" rx="2" fill="#17233F" />
      <g clipPath="url(#above-slot)">
        <g className="drop-ballot">
          <rect x="62" y="6" width="76" height="92" fill="#fff" stroke="#17233F" strokeWidth="3" />
          <path d="M72 22h56" stroke="#B9C8D6" strokeWidth="5" />
          <g transform="translate(82 38) rotate(-9 18 18) scale(.76)" stroke="#D3222F" strokeWidth="5" fill="none">
            <circle cx="24" cy="24" r="20" /><path d="M21 11v26M21 20.5l11 7" />
          </g>
        </g>
      </g>
      <path d="M8 108h184v78H8z" fill="#1E46A8" stroke="#17233F" strokeWidth="4" strokeLinejoin="round" />
      <text x="100" y="156" textAnchor="middle" fill="#fff" fontSize="25" fontWeight="700" fontFamily="Hahmlet, serif">투표함</text>
    </svg>
  );
}

function Done(props: Props) {
  const { poll, receipt, onNextPerson } = props;
  const [stayedOpen, setStayedOpen] = useState(false);
  const named = !poll.anonymous || poll.authMode === "roster";
  useEffect(() => { window.scrollTo({ top: 0 }); }, []);
  const close = () => {
    window.close();
    // QR로 연 탭은 브라우저가 스스로 닫지 못하게 막는다
    setTimeout(() => setStayedOpen(true), 300);
  };
  return (
    <>
      <div className="text-center pt-6" role="status">
        <BallotBox />
        <h1 className="font-title text-4xl font-bold mt-7">투표가 끝났습니다</h1>
        <p className="mt-4 text-lg leading-relaxed">
          {receipt?.name ? <><strong className="font-bold">{receipt.name}</strong> 님의 표가 저장되었습니다.</> : "표가 저장되었습니다."}
          <br />이제 이 화면을 닫아도 됩니다.
        </p>
      </div>
      <div className="mt-7 flex flex-col gap-3 max-w-xs mx-auto">
        <button onClick={close} className="btn-primary min-h-[54px] text-lg">화면 닫기</button>
        {stayedOpen && <p role="alert" className="text-center text-sm bg-white px-4 py-3">이 브라우저는 버튼으로 닫히지 않습니다. 탭을 직접 닫거나 홈 화면으로 나가세요. 투표는 이미 저장되었습니다.</p>}
        {named && !props.isClosed && <button onClick={onNextPerson} className="btn-plain">이 기기로 다른 사람 투표하기</button>}
      </div>
      <ResultSection {...props} />
    </>
  );
}

function BallotForm(props: Props) {
  const { poll, options, isClosed, isWorking, submitVote } = props;
  const limit = poll.voteLimit ?? 1;
  const needName = !poll.anonymous || poll.authMode === "roster";
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState("");
  // 고르는 사이 선생님이 보기를 지우거나 고를 수 있는 수를 줄였을 수 있다
  const selected = picked.filter((id) => options.some((o) => o.id === id)).slice(0, limit);
  const locked = isClosed || isWorking;

  const toggle = (id: string) => {
    setError("");
    if (selected.includes(id)) setPicked(selected.filter((x) => x !== id));
    else if (limit === 1) setPicked([id]);
    else if (selected.length < limit) setPicked([...selected, id]);
    else setError(`${limit}개까지 고를 수 있습니다. 바꾸려면 찍은 도장을 다시 눌러 지우세요.`);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needName && !name.trim()) { setError("이름이나 번호를 적어 주세요."); return; }
    if (!selected.length) { setError("보기를 눌러 도장을 찍어 주세요."); return; }
    setError(await submitVote(name, selected));
  };

  const desc = poll.desc === DEFAULT_DESC ? "" : poll.desc;
  return (
    <>
      <form onSubmit={submit}>
        {isClosed && <p className="mb-4 bg-ink text-white font-semibold text-center px-4 py-3">투표가 마감되어 더 이상 넣을 수 없습니다.</p>}
        <div className="paper">
          <div className="px-5 py-6 text-center border-b-2 border-ink">
            <h1 className="font-title text-3xl font-bold leading-snug">{poll.title}</h1>
            {desc && <p className="mt-3 whitespace-pre-wrap leading-relaxed">{desc}</p>}
          </div>
          {needName && (
            <div className="px-5 py-4 border-b-2 border-ink">
              <label htmlFor="voter-name" className="block font-semibold mb-2">이름 또는 번호</label>
              <input id="voter-name" value={name} onChange={(e) => { setName(e.target.value); setError(""); }} maxLength={NAME_MAX} disabled={locked} autoComplete="off"
                className="field text-lg" placeholder={poll.authMode === "roster" ? "선생님이 정한 이름(번호) 그대로" : ""} />
              {poll.anonymous && <p className="text-sm text-muted mt-2">익명 투표입니다. 이름은 두 번 투표하지 않았는지 확인할 때만 씁니다.</p>}
            </div>
          )}
          <p className="px-5 py-2.5 text-[15px] bg-desk/50 border-b border-ink">{limit === 1 ? "하나를 눌러 도장을 찍으세요." : `${limit}개까지 눌러 도장을 찍으세요. (${selected.length}/${limit})`}</p>
          <ol>
            {options.map((o, i) => {
              const on = selected.includes(o.id);
              return (
                <li key={o.id} className="border-b border-ink last:border-b-0">
                  <button type="button" onClick={() => toggle(o.id)} disabled={locked} aria-pressed={on} aria-label={o.label}
                    className="w-full flex items-stretch text-left min-h-[72px] enabled:hover:bg-desk/30 disabled:cursor-not-allowed focus-visible:outline-offset-[-4px]">
                    <span className="w-12 shrink-0 grid place-items-center border-r border-ink font-title text-xl font-bold">{i + 1}</span>
                    <span className="flex-1 min-w-0 self-center px-4 py-3 text-xl font-semibold">{o.label}</span>
                    <span className="w-20 shrink-0 grid place-items-center border-l border-ink">
                      {on && <Stamp className="stamp-press w-12 h-12 text-stamp" />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
        {error && <p role="alert" className="mt-4 bg-white border-l-4 border-stamp px-4 py-3 font-medium whitespace-pre-line">{error}</p>}
        {!isClosed && <button type="submit" disabled={isWorking} className="btn-primary w-full min-h-[58px] text-xl mt-5">{isWorking ? "넣는 중…" : "투표함에 넣기"}</button>}
      </form>
      <ResultSection {...props} />
    </>
  );
}

export function StudentView(props: Props) {
  return (
    <main className="max-w-xl mx-auto px-4 py-6 sm:py-10">
      {props.receipt ? <Done {...props} /> : <BallotForm {...props} />}
    </main>
  );
}
