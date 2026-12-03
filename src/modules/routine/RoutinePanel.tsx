import { useState } from "react";
import { doneToday, useRoutineDay, useRoutines } from "./store";

// 홈의 "매일 루틴" 칸: 입력줄에 적어 추가하고, 체크하면 오늘 한 것으로 남는다. 다음 날 아침 9시에 체크가 풀린다.
// 행 왼쪽 손잡이를 끌어 순서를 바꾼다.
export default function RoutinePanel() {
  const routines = useRoutines((s) => s.routines);
  const add = useRoutines((s) => s.add);
  const rename = useRoutines((s) => s.rename);
  const setDone = useRoutines((s) => s.setDone);
  const remove = useRoutines((s) => s.remove);
  const reorder = useRoutines((s) => s.reorder);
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
    </>
  );
}
