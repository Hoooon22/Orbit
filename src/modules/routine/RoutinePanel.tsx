import { useEffect, useState } from "react";
import { todayStr } from "../../shared/dates";
import { doneToday, useRoutines } from "./store";

// 홈의 "매일 루틴" 칸: 입력줄에 적어 추가하고, 체크하면 오늘 한 것으로 남는다. 다음 날이면 체크가 풀린다.
export default function RoutinePanel() {
  const routines = useRoutines((s) => s.routines);
  const add = useRoutines((s) => s.add);
  const rename = useRoutines((s) => s.rename);
  const setDone = useRoutines((s) => s.setDone);
  const remove = useRoutines((s) => s.remove);
  const [draft, setDraft] = useState("");

  // 창을 켜 둔 채 자정을 넘겨도 체크가 풀리게 날짜를 1분마다 다시 본다
  const [today, setToday] = useState(todayStr);
  useEffect(() => {
    const t = window.setInterval(() => setToday(todayStr()), 60_000);
    return () => window.clearInterval(t);
  }, []);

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
            <li key={r.id} className={"todo-row" + (done ? " done" : "")}>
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
