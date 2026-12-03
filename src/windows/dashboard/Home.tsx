import { useState } from "react";
import { QUICK_MEMO } from "../../shared/api";
import { todayStr } from "../../shared/dates";
import { describeParsed, parseTodoInput } from "../../shared/todoParse";
import Editor from "../../modules/memo/Editor";
import RoutinePanel from "../../modules/routine/RoutinePanel";
import { doneToday, useRoutines } from "../../modules/routine/store";
import { pendingNow, useTodos } from "../../modules/todo/store";
import TodoPanel from "../../modules/todo/TodoPanel";
import HomeTimers from "../../modules/timer/HomeTimers";
import ClipboardPanel from "../../modules/clipboard/ClipboardPanel";

type Props = {
  onOpenTodos: () => void;
  onOpenTimer: () => void;
};

// 대시보드 홈: 한 화면에 할 일·타이머 / 빠른 메모 / 매일 루틴·클립보드
export default function Home({ onOpenTodos, onOpenTimer }: Props) {
  const todos = useTodos((s) => s.todos);
  const addTodo = useTodos((s) => s.add);
  const [draft, setDraft] = useState("");
  const preview = describeParsed(parseTodoInput(draft));
  const pending = pendingNow(todos);

  // 오늘 아직 안 한 루틴 수
  const today = todayStr();
  const routinesLeft = useRoutines((s) => s.routines.filter((r) => !doneToday(r, today)).length);

  // 홈의 입력은 늘 당장 할 일로 들어간다. 장기로 보내는 건 행의 🗂로.
  const submitTodo = () => {
    if (!draft.trim()) return;
    addTodo(draft);
    setDraft("");
  };

  return (
    <div className="home">
      <section className="home-col">
        <h2 className="home-title">
          당장 할 일 {pending > 0 && <span className="home-count">{pending}</span>}
          <button className="home-link" onClick={onOpenTodos}>
            전체 보기 ›
          </button>
        </h2>
        <div className="home-card home-todo">
          <div className="orb-todo-add">
            <input
              value={draft}
              placeholder="할 일 입력 후 Enter (예: 내일 3시 회의)"
              spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitTodo();
                if (e.key === "Escape" && draft) {
                  e.stopPropagation(); // 입력이 있으면 창을 닫지 않고 입력만 비운다
                  setDraft("");
                }
              }}
            />
            {preview && <div className="orb-todo-preview">→ {preview}</div>}
          </div>
          <TodoPanel />
        </div>
        <h2 className="home-title">
          타이머
          <button className="home-link" onClick={onOpenTimer}>
            전체 보기 ›
          </button>
        </h2>
        <div className="home-card home-timers">
          <HomeTimers />
        </div>
      </section>

      <section className="home-col">
        <h2 className="home-title">빠른 메모</h2>
        <div className="home-card home-quick">
          <Editor
            path={QUICK_MEMO}
            compact
            onRename={async () => false}
            isFavorite={false}
            onToggleFavorite={() => {}}
          />
        </div>
      </section>

      <section className="home-col">
        <h2 className="home-title">
          매일 루틴 {routinesLeft > 0 && <span className="home-count">{routinesLeft}</span>}
        </h2>
        <div className="home-card home-routine">
          <RoutinePanel />
        </div>
        <h2 className="home-title">클립보드</h2>
        <div className="home-card home-clip">
          <ClipboardPanel layout="compact" />
        </div>
      </section>
    </div>
  );
}
