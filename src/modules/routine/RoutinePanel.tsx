import { useState } from "react";
import NotePopover from "../todo/NotePopover";
import { doneToday, useRoutineDay, useRoutines } from "./store";

// 홈의 "매일 루틴" 칸: 입력줄에 적어 추가하고, 체크하면 오늘 한 것으로 남는다. 다음 날 아침 9시에 체크가 풀린다.
// 행 왼쪽 손잡이를 끌어 순서를 바꾸고, 오른쪽 시각 칸에 시각을 적으면 그때 펫이 알려 준다. 펫 패널의 루틴 탭도 이걸 쓴다.
// 📝를 누르면 그 루틴에 메모를 적는 작은 창이 뜬다 (할 일과 같은 창).
export default function RoutinePanel() {
  const routines = useRoutines((s) => s.routines);
  const add = useRoutines((s) => s.add);
  const rename = useRoutines((s) => s.rename);
  const setDone = useRoutines((s) => s.setDone);
  const remove = useRoutines((s) => s.remove);
  const setTime = useRoutines((s) => s.setTime);
  const reorder = useRoutines((s) => s.reorder);
  const setNote = useRoutines((s) => s.setNote);
  const [note, setNoteFor] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const noteRoutine = note && routines.find((r) => r.id === note.id);
  const [draft, setDraft] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; before: boolean } | null>(null);
  const today = useRoutineDay();

  const submit = () => {
    add(draft);
    setDraft("");
  };

  return (
    <>
      <div className="orb-todo-add">
        <input
          value={draft}
          placeholder="매일 할 일 입력 후 Enter (예: 물 2L, 운동)"
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") submit();
            if (e.key === "Escape" && draft) {
              e.stopPropagation(); // 입력이 있으면 창을 닫지 않고 입력만 비운다
              setDraft("");
            }
          }}
        />
      </div>
      <ul className="todo-rows routine-rows">
        {routines.map((r) => {
          const done = doneToday(r, today);
          return (
            <li
              key={r.id}
              className={
                "todo-row" +
                (done ? " done" : "") +
                (dropAt?.id === r.id ? (dropAt.before ? " drop-before" : " drop-after") : "")
              }
              onDragOver={(e) => {
                if (!dragId || dragId === r.id) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const box = e.currentTarget.getBoundingClientRect();
                setDropAt({ id: r.id, before: e.clientY < box.top + box.height / 2 });
              }}
              onDragLeave={() => setDropAt((x) => (x?.id === r.id ? null : x))}
              onDrop={(e) => {
                e.preventDefault();
                if (dragId && dragId !== r.id && dropAt?.id === r.id) reorder(dragId, r.id, dropAt.before);
                setDragId(null);
                setDropAt(null);
              }}
            >
              <span
                className="todo-row-handle"
                title="끌어서 순서 바꾸기"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("application/x-routine", r.id);
                  e.dataTransfer.effectAllowed = "move";
                  setDragId(r.id);
                }}
                onDragEnd={() => {
                  setDragId(null);
                  setDropAt(null);
                }}
              >
                ⠿
              </span>
              <input
                type="checkbox"
                checked={done}
                onChange={(e) => setDone(r.id, e.target.checked)}
                aria-label={`오늘 완료: ${r.text}`}
              />
              <input
                key={r.text}
                className="todo-row-text"
                defaultValue={r.text}
                spellCheck={false}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== r.text) rename(r.id, v);
                  else e.target.value = r.text;
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    e.currentTarget.value = r.text; // 되돌림
                    e.currentTarget.blur();
                  }
                }}
              />
              <button
                className={"todo-row-act note" + (r.note ? " has" : "") + (note?.id === r.id ? " open" : "")}
                title={r.note || "메모 적기"}
                aria-label={`메모: ${r.text}`}
                onClick={(e) =>
                  setNoteFor(note?.id === r.id ? null : { id: r.id, anchor: e.currentTarget })
                }
              >
                📝
              </button>
              <input
                type="time"
                className={"routine-time" + (r.time ? "" : " empty")}
                value={r.time ?? ""}
                title={r.time ? "이 시각에 펫이 알려 줍니다 (지우면 알림 끔)" : "알림 시각 정하기"}
                aria-label={`알림 시각: ${r.text}`}
                onChange={(e) => setTime(r.id, e.target.value || null)}
              />
              <button
                className="todo-row-act del"
                title="루틴 삭제"
                aria-label={`루틴 삭제: ${r.text}`}
                onClick={() => remove(r.id)}
              >
                ✕
              </button>
            </li>
          );
        })}
        {routines.length === 0 && (
          <li className="todo-rows-empty">날마다 할 일을 적어 두면 매일 새로 체크할 수 있습니다</li>
        )}
      </ul>
      {noteRoutine && note && (
        <NotePopover
          key={note.id}
          note={noteRoutine.note}
          anchor={note.anchor}
          onSave={(v) => setNote(note.id, v ?? null)}
          onClose={() => setNoteFor(null)}
        />
      )}
    </>
  );
}
