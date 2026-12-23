import QRCode from "react-qr-code";
import type { Option, Poll } from "../store";
import { Results } from "../ui";

/** 전자칠판(전체화면). 밝은 교실에서도 뒷자리까지 보이도록 밝은 바탕에 크게 쓴다. */
export function BoardView({ poll, options, votedCount, isClosed, isVisible, studentLink, onClose }: {
  poll: Poll; options: Option[]; votedCount: number; isClosed: boolean; isVisible: boolean; studentLink: string; onClose: () => void;
}) {
  const expected = poll.expectedVoters ?? 0;
  return (
    <div className="fixed inset-0 z-50 bg-desk flex flex-col p-5 lg:p-8 gap-5 lg:gap-7 overflow-auto">
      <header className="flex items-start justify-between gap-6">
        <h1 className="font-title text-4xl lg:text-5xl font-bold leading-tight">{poll.title}</h1>
        <button onClick={onClose} className="btn-plain shrink-0">발표 화면 닫기</button>
      </header>
      <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-5 lg:gap-7">
        <aside className="md:w-[300px] lg:w-[340px] shrink-0 flex flex-col gap-5">
          {isClosed ? (
            <p className="bg-ink text-white font-title font-bold text-3xl text-center px-4 py-10">투표가<br />마감되었습니다</p>
          ) : (
            <div className="paper p-5">
              <QRCode value={studentLink} size={300} fgColor="#17233F" className="w-full h-auto max-h-[42vh]" />
              <p className="text-center text-xl font-semibold mt-4">휴대폰 카메라로 찍어 투표하세요</p>
            </div>
          )}
          <p className="text-2xl font-semibold leading-snug" aria-live="polite">
            {expected > 0 ? `${expected}명 가운데 ` : ""}<span className="font-bold text-4xl tabular-nums">{votedCount}</span>명이 투표했습니다
          </p>
        </aside>
        <section className="paper flex-1 min-w-0 min-h-0 px-6 lg:px-9 py-3 overflow-auto">
          {isVisible ? <Results options={options} closed={isClosed} big /> : (
            <p className="h-full min-h-[200px] grid place-items-center text-center text-3xl font-semibold text-muted">결과는 마감하면 공개됩니다</p>
          )}
        </section>
      </div>
    </div>
  );
}
