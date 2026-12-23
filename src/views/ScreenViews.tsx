// 교실 화면에 크게 띄우는 두 화면: 투표할 때는 QR, 끝나면 결과 발표
import React, { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "react-qr-code";
import type { Option, Poll } from "../store";
import { Tally } from "../ui";

function Screen({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <main className="fixed inset-0 z-50 bg-desk flex flex-col p-5 lg:p-8 gap-5 lg:gap-7 overflow-auto">
      <header className="flex items-start justify-between gap-6">
        <h1 className="font-title text-3xl sm:text-4xl lg:text-5xl font-bold leading-tight">{title}</h1>
        <button onClick={onClose} className="btn-plain shrink-0">닫기</button>
      </header>
      {children}
    </main>
  );
}

/** 득표는 일부러 보여 주지 않는다. 앞선 보기를 따라 찍지 않게 하기 위해서다. */
export function QrScreen({ poll, votedCount, isClosed, studentLink, onClose }: {
  poll: Poll; votedCount: number; isClosed: boolean; studentLink: string; onClose: () => void;
}) {
  const expected = poll.expectedVoters ?? 0;
  return (
    <Screen title={poll.title} onClose={onClose}>
      <div className="flex-1 flex flex-col md:flex-row items-center justify-center gap-8 lg:gap-16">
        {isClosed ? (
          <p className="bg-ink text-white font-title font-bold text-4xl lg:text-5xl text-center leading-snug px-12 py-16">투표가<br />마감되었습니다</p>
        ) : (
          <div className="paper p-5 lg:p-7 shrink-0">
            <QRCode value={studentLink} size={640} fgColor="#17233F" style={{ width: "min(80vw, 66vh)", height: "auto" }} />
          </div>
        )}
        <div className="max-w-md text-center md:text-left">
          {!isClosed && <p className="text-3xl lg:text-4xl font-bold leading-snug">휴대폰 카메라로 찍어 투표하세요</p>}
          <p className="text-2xl lg:text-3xl font-medium mt-6 leading-snug" aria-live="polite">
            {expected > 0 ? `${expected}명 가운데 ` : ""}<strong className="text-5xl lg:text-6xl tabular-nums">{votedCount}</strong>명이 투표했습니다
          </p>
          {!isClosed && <p className="mt-8 text-lg text-muted break-all">{studentLink}</p>}
        </div>
      </div>
    </Screen>
  );
}

const LAST = 5;           // 마지막 몇 표는 긴장감 있게 천천히 연다
const LAST_STEP = 1000;
const EARLY_MS = 7500;    // 그 앞의 표는 아무리 많아도 이 시간 안에 연다
const EARLY_STEP = 500;

/** 모든 표를 무작위 순서로 섞고, 각 표를 여는 시각을 정한다. */
function planCount(options: Option[]) {
  const order = options.flatMap((o) => Array<string>(o.votes).fill(o.id));
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const step = Math.min(EARLY_STEP, EARLY_MS / Math.max(1, order.length - LAST));
  let t = 300;
  return { order, times: order.map((_, i) => (t += order.length - i <= LAST ? LAST_STEP : step)) };
}

/** 보기마다 한 줄씩, 달리기 레인처럼 놓는다. 보기가 많으면 줄을 낮춰 한 화면에 모두 보이게 한다. */
function Race({ options, best, activeId, counting, done }: {
  options: Option[]; best: number; activeId?: string; counting: boolean; done: boolean;
}) {
  const lead = Math.max(0, ...options.map((o) => o.votes));
  const fit = (px: number, vh: number, floor: number) => `max(${floor}px, min(${px}px, ${vh / options.length}vh))`;
  return (
    <ol className="min-h-full flex flex-col">
      {options.map((o) => {
        const first = lead > 0 && o.votes === lead;
        return (
          <li key={o.id} className={`flex-1 flex flex-wrap sm:flex-nowrap items-center gap-x-5 px-3 py-1 border-b border-rule last:border-b-0 transition-colors duration-300 ${o.id === activeId ? "bg-desk/70" : ""}`}>
            <div className="w-full sm:w-[28%] shrink-0 font-semibold leading-tight" style={{ fontSize: fit(34, 26, 17) }}>
              {o.label || "(이름 없는 보기)"}
              {done && first && <span className="stamp-press inline-block align-middle ml-3 text-stamp border-[3px] border-stamp rounded-sm px-2 font-bold text-[.72em]">최다 득표</span>}
            </div>
            <div className="flex-1 min-w-0"><Tally votes={o.votes} max={best} size={fit(76, 50, 26)} /></div>
            <div className={`shrink-0 font-bold tabular-nums leading-none transition-colors ${counting && first ? "text-stamp" : ""}`} style={{ fontSize: fit(64, 42, 24) }}>
              {o.votes}<span className="font-medium ml-1 text-[.45em]">표</span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function RevealScreen({ poll, options, onFinish, onClose }: {
  poll: Poll; options: Option[]; onFinish: () => void; onClose: () => void;
}) {
  // 발표하는 동안에는 처음 연 결과를 그대로 쓴다
  const [final] = useState(options);
  const [round, setRound] = useState(0);
  const [phase, setPhase] = useState<"ready" | "counting" | "done">("ready");
  const [opened, setOpened] = useState(0);
  const plan = useMemo(() => planCount(final), [final, round]);
  const total = plan.order.length;

  const finish = useRef(onFinish);
  finish.current = onFinish;
  useEffect(() => { if (phase === "done") finish.current(); }, [phase]);

  useEffect(() => {
    if (phase !== "counting") return;
    const start = performance.now();
    const timer = setInterval(() => {
      const elapsed = performance.now() - start;
      const n = plan.times.filter((t) => t <= elapsed).length;
      setOpened(n);
      // 마지막 획이 다 그어진 뒤에 1위를 밝힌다
      if (n === total && elapsed > (plan.times[total - 1] ?? 0) + 900) setPhase("done");
    }, 40);
    return () => clearInterval(timer);
  }, [phase, plan, total]);

  const shown = useMemo(() => {
    if (phase === "done") return final;
    const votes: Record<string, number> = {};
    plan.order.slice(0, phase === "ready" ? 0 : opened).forEach((id) => (votes[id] = (votes[id] ?? 0) + 1));
    return final.map((o) => ({ ...o, votes: votes[o.id] ?? 0 }));
  }, [final, plan, opened, phase]);

  const best = Math.max(0, ...final.map((o) => o.votes));
  const winners = final.filter((o) => best > 0 && o.votes === best);
  const start = () => { setOpened(0); setRound((n) => n + 1); setPhase("counting"); };

  return (
    <Screen title={poll.title} onClose={onClose}>
      <section aria-label="개표 결과" className="paper flex-1 min-h-0 px-5 lg:px-10 py-3 overflow-auto">
        <Race key={round} options={shown} best={best} counting={phase === "counting"} done={phase === "done"}
          activeId={phase === "counting" && opened > 0 ? plan.order[opened - 1] : undefined} />
      </section>
      <footer className="flex flex-wrap items-center justify-between gap-4 min-h-[60px]">
        <p className="text-2xl lg:text-3xl font-semibold leading-snug" aria-live={phase === "counting" ? "off" : "polite"}>
          {phase === "ready" && `모두 ${total}표입니다. 이제 한 표씩 엽니다.`}
          {phase === "counting" && <span className="tabular-nums">{total}표 가운데 {opened}표를 열었습니다</span>}
          {phase === "done" && (winners.length > 1
            ? `가장 많은 표: ${winners.map((o) => o.label).join(", ")} (각 ${best}표로 같음)`
            : `가장 많은 표: ${winners[0]?.label ?? "없음"} (${best}표)`)}
        </p>
        <div className="flex gap-3">
          {phase !== "done" && <button onClick={() => setPhase("done")} className="btn-plain min-h-[56px] text-lg">바로 결과 보기</button>}
          {phase === "ready" && <button onClick={start} autoFocus className="btn-primary min-h-[56px] px-8 text-xl">개표 시작</button>}
          {phase === "done" && <button onClick={start} className="btn-plain min-h-[56px] text-lg">다시 보기</button>}
        </div>
      </footer>
    </Screen>
  );
}
