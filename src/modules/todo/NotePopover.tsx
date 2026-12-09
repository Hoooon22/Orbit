import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Props = {
  note?: string;
  anchor: HTMLElement; // 메모 버튼. 이 아래(자리가 없으면 위)에 붙는다
  onSave: (note: string | undefined) => void; // 비우면 undefined (메모 지움)
  onClose: () => void;
};

const WIDTH = 240;

// 할 일·루틴 한 줄에 붙이는 작은 메모 창. 저장 버튼 없이 칸을 벗어나거나 창이 닫힐 때 저장된다.
// 바깥을 누르거나 Esc로 닫는다 (Enter는 줄바꿈).
export default function NotePopover({ note, anchor, onSave, onClose }: Props) {
  const [draft, setDraft] = useState(note ?? "");
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  // 닫히는 길이 여럿(바깥 클릭·Esc·버튼 다시 누름·행이 사라짐)이라 언마운트 때도 저장한다
  const live = useRef({ draft, saved: note ?? "", onSave });
  live.current.draft = draft;
  live.current.onSave = onSave;

  const commit = () => {
    const c = live.current;
    const v = c.draft.trim();
    if (v === c.saved) return;
    c.saved = v;
    c.onSave(v || undefined);
  };

  useEffect(() => commit, []);

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const h = ref.current?.offsetHeight ?? 0;
    const left = Math.min(Math.max(8, r.right - WIDTH), window.innerWidth - WIDTH - 8);
    let top = r.bottom + 4;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    setPos({ left, top });
  }, [anchor]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const el = e.target as Node;
      if (ref.current?.contains(el) || anchor.contains(el)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault(); // 창·패널을 닫는 Esc 처리보다 먼저 받아 이 창만 닫는다
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div className="note-pop" ref={ref} style={pos}>
      <textarea
        value={draft}
        placeholder="메모"
        spellCheck={false}
        autoFocus
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
      />
    </div>,
    document.body,
  );
}
