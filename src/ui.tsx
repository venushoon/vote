import React, { useCallback, useEffect, useRef, useState } from "react";
import type { Option } from "./store";
import { clearDirty, markDirty } from "./saving";

/** 기표 도장 */
export function Stamp({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth={5} aria-hidden="true" className={className}>
      <circle cx="24" cy="24" r="20" />
      <path d="M21 11v26M21 20.5l11 7" />
    </svg>
  );
}

/* ---------- 正 자 개표 ---------- */
const STROKES = ["M2.5 3h15", "M10 3v14", "M10 10h6", "M5 9v8", "M1.5 17h17"];
const TALLY_LIMIT = 100;

/** 다섯 표마다 正 한 글자. 글자 폭을 모든 줄에서 같게 해 길이로도 비교할 수 있다. */
export function Tally({ votes, max, size }: { votes: number; max: number; size: string }) {
  if (max > TALLY_LIMIT) {
    return <div style={{ height: size }} className="flex items-center"><div className="h-1/2 bg-stamp transition-all duration-500" style={{ width: `${(votes / max) * 100}%` }} /></div>;
  }
  const slots = Math.max(1, Math.ceil(max / 5));
  return (
    <div className="flex items-center" style={{ minHeight: size }}>
      {Array.from({ length: Math.ceil(votes / 5) }, (_, g) => (
        <svg key={g} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2.4} aria-hidden="true"
          className="text-stamp shrink-0" style={{ width: `min(${size}, ${100 / slots}%)`, padding: 2 }}>
          {STROKES.slice(0, votes - g * 5).map((d, i) => <path key={i} d={d} className="tally-stroke" />)}
        </svg>
      ))}
    </div>
  );
}

/** wide: 넓은 화면에서 이름, 正 자, 득표를 한 줄에 놓고 비율도 보여 준다 */
export function Results({ options, closed, wide = false }: { options: Option[]; closed: boolean; wide?: boolean }) {
  const max = Math.max(0, ...options.map((o) => o.votes));
  const total = options.reduce((a, o) => a + o.votes, 0);
  return (
    <ol>
      {options.map((o) => (
        <li key={o.id} className={`flex items-end gap-4 border-b border-rule last:border-b-0 ${wide ? "py-3 sm:py-4 sm:items-center" : "py-3"}`}>
          <div className={`flex-1 min-w-0 ${wide ? "sm:flex sm:items-center" : ""}`}>
            <div className={`font-semibold flex flex-wrap items-center gap-x-3 ${wide ? "sm:w-[30%] sm:shrink-0 sm:pr-5 sm:text-lg" : ""}`}>
              {o.label || "(이름 없는 보기)"}
              {closed && max > 0 && o.votes === max && <span className="text-stamp border-2 border-stamp rounded-sm px-1.5 text-xs font-bold">최다 득표</span>}
            </div>
            <div className="flex-1 min-w-0"><Tally votes={o.votes} max={max} size={wide ? "40px" : "34px"} /></div>
          </div>
          <div className="shrink-0 min-w-[3.75rem] text-right font-bold tabular-nums text-2xl">{o.votes}<span className="font-medium ml-0.5 text-sm">표</span></div>
          {wide && <div className="shrink-0 w-12 text-right text-muted tabular-nums">{total ? Math.round((o.votes / total) * 100) : 0}%</div>}
        </li>
      ))}
    </ol>
  );
}

/* ---------- 입력 ---------- */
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
    clearDirty(flush);
  }, []);
  useEffect(() => flush, [flush]);
  return {
    value: draft ?? value,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const v = e.target.value;
      setDraft(v);
      pending.current = () => commit(v);
      markDirty(flush);
      clearTimeout(timer.current);
      if (delay) timer.current = setTimeout(flush, delay);
    },
    onBlur: () => { flush(); setDraft(null); },
  };
}

type DraftProps = { value: string; onCommit: (v: string) => void; delay?: number };
export function DraftInput({ value, onCommit, delay, ...rest }: DraftProps & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur">) {
  const draft = useDraft(value, onCommit, delay);
  return <input {...rest} {...draft} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }} />;
}
export function DraftTextarea({ value, onCommit, delay, ...rest }: DraftProps & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange" | "onBlur">) {
  const draft = useDraft(value, onCommit, delay);
  return <textarea {...rest} {...draft} />;
}

/** 나란히 놓인 선택지 중 하나를 고른다. */
export function Choice<T extends string | number>({ label, value, items, onPick, disabled, help }: {
  label: string; value: T; items: Array<[T, string]>; onPick: (v: T) => void; disabled?: boolean; help?: React.ReactNode;
}) {
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="font-semibold mb-2">{label}</legend>
      <div className={`flex border border-ink/40 rounded-md overflow-hidden ${disabled ? "opacity-50" : ""}`}>
        {items.map(([v, text]) => (
          <label key={String(v)} className={`relative flex-1 min-h-[44px] px-2 grid place-items-center text-center text-[15px] leading-tight border-l border-ink/40 first:border-l-0 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-pen ${disabled ? "cursor-not-allowed" : "cursor-pointer"} ${v === value ? "bg-ink text-white font-semibold" : "bg-white hover:bg-desk/50"}`}>
            <input type="radio" name={label} className="sr-only" checked={v === value} onChange={() => onPick(v)} />
            {text}
          </label>
        ))}
      </div>
      {help && <p className="text-sm text-muted mt-2">{help}</p>}
    </fieldset>
  );
}
