import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { captureStart } from "../../shared/api";
import { useSettings } from "../../shared/stores/settings";
import { reportError, useError } from "../../shared/stores/error";
import { useMemoStore } from "../../modules/memo/store";
import { useRoutines } from "../../modules/routine/store";
import { useTodos } from "../../modules/todo/store";
import { useEvents } from "../../modules/calendar/store";
import { useGoogle } from "../../modules/calendar/googleStore";
import { useClipboard } from "../../modules/clipboard/store";
import { useLauncher } from "../../modules/launcher/store";
import { useUsage } from "../../modules/usage/store";
import { useTimers } from "../../modules/timer/store";
import UsageView from "../../modules/usage/UsageView";
import Clock from "../../modules/calendar/Clock";
import CalendarView from "../../modules/calendar/CalendarView";
import ClipboardPanel from "../../modules/clipboard/ClipboardPanel";
import LauncherSettings from "../../modules/launcher/LauncherSettings";
import TodoList from "../../modules/todo/TodoList";
import TimerView from "../../modules/timer/TimerView";
import TimerHeadButton from "../../modules/timer/TimerHeadButton";
import TerminalView from "../../modules/terminal/TerminalView";
import SettingsView from "./SettingsView";
import MemoView from "./MemoView";
import Home from "./Home";
import type { CommandId } from "../../modules/launcher/commands";
import Palette from "../../modules/palette/Palette";
import ShortcutHelp from "./ShortcutHelp";

export type View =
  | "home"
  | "ai"
  | "memo"
  | "todo"
  | "timer"
  | "calendar"
  | "clipboard"
  | "launcher"
  | "stats"
  | "settings";

const NAV: [View, string][] = [
  ["home", "홈"],
  ["ai", "AI"],
  ["memo", "메모"],
  ["todo", "할 일"],
  ["timer", "타이머"],
  ["calendar", "캘린더"],
  ["clipboard", "클립보드"],
  ["launcher", "런처"],
  ["stats", "통계"],
  ["settings", "설정"],
];

// 레일 아이콘: 16×16 단색 선 (색·굵기는 바깥 svg 속성). 이모지는 흑백 디자인과 어긋나 쓰지 않는다.
const ICON: Record<View, JSX.Element> = {
  home: (
    <>
      <path d="M2.5 8 8 3l5.5 5" />
      <path d="M4 7.5V13h8V7.5" />
    </>
  ),
  ai: (
    <>
      <rect x="2" y="3" width="12" height="10" />
      <path d="m4.5 7 1.5 1.5-1.5 1.5M8.5 10h3" />
    </>
  ),
  memo: (
    <>
      <rect x="3" y="2.5" width="10" height="11" />
      <path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" />
    </>
  ),
  todo: (
    <>
      <rect x="2.5" y="2.5" width="11" height="11" />
      <path d="m5 8 2 2 4-4" />
    </>
  ),
  timer: (
    <>
      <circle cx="8" cy="9" r="5.5" />
      <path d="M8 6v3l2 1.5M6.5 2h3" />
    </>
  ),
  calendar: (
    <>
      <rect x="2.5" y="3.5" width="11" height="10" />
      <path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" />
    </>
  ),
  clipboard: (
    <>
      <rect x="3.5" y="3" width="9" height="11" />
      <path d="M6 3V2h4v1M5.5 7h5M5.5 9.5h5" />
    </>
  ),
  launcher: (
    <>
      <path d="m3 4 4 4-4 4" />
      <path d="M8.5 12H13" />
    </>
  ),
  stats: (
    <>
      <path d="M3 13V8M6.5 13V4M10 13V6.5M13.5 13V10" />
      <path d="M2 13.5h12" />
    </>
  ),
  settings: (
    <>
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      <circle cx="10" cy="4.5" r="1.5" fill="currentColor" />
      <circle cx="6" cy="8" r="1.5" fill="currentColor" />
      <circle cx="9" cy="11.5" r="1.5" fill="currentColor" />
    </>
  ),
};

const isView = (s: string): s is View => NAV.some(([v]) => v === s);

// 통합 검색에서 화면 이동 명령 옆에 보여 줄 단축키 (레일 순서 = Ctrl+1~9)
const NAV_SHORTCUTS: Partial<Record<CommandId, string>> = {
  ...Object.fromEntries(NAV.slice(0, 9).map(([v], i) => [v, `Ctrl+${i + 1}`])),
  shortcuts: "Ctrl+/",
};

// 레일에서 아래쪽으로 떼어 두는 화면 (가끔 쓰는 것). 순서는 그대로라 Ctrl+숫자는 변하지 않는다
const RAIL_LOW_FROM: View = "launcher";

// Orbit 창. 왼쪽 레일로 화면을 고른다. 이 창 하나가 앱의 전부이고, 닫으면 오브와 트레이만 남는다.
export default function Dashboard() {
  const loaded = useSettings((s) => s.loaded);
  const pinned = useSettings((s) => s.settings.pinned);
  const [view, setView] = useState<View>("home");
  const [calendarDate, setCalendarDate] = useState<string | null>(null);
  const [memoPath, setMemoPath] = useState<{ path: string; seq: number } | null>(null);
  const [launcherFocus, setLauncherFocus] = useState(0); // Alt+Space로 들어오면 런처 화면의 실행 입력창에 포커스
  const [maximized, setMaximized] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false); // 통합 검색 (Ctrl+K)
  const [helpOpen, setHelpOpen] = useState(false); // 단축키 도움말 (Ctrl+/)
  const error = useError((s) => s.error);
  const clearError = useError((s) => s.clear);

  useEffect(() => {
    void useSettings.getState().init();
    useMemoStore.getState().init();
    useTodos.getState().init();
    useRoutines.getState().init();
    useEvents.getState().init();
    useGoogle.getState().init();
    useClipboard.getState().init();
    useLauncher.getState().init();
    useUsage.getState().init();
    useTimers.getState().init();
  }, []);

  const openMemo = (path: string) => {
    setMemoPath((m) => ({ path, seq: (m?.seq ?? 0) + 1 }));
    setView("memo");
  };

  // Rust(오브·트레이·단축키)가 보내는 "이 화면으로" 요청: "calendar@2026-09-08", "launcher", "memo@QuickMemo.md"
  useEffect(() => {
    const un = listen<string>("navigate", (e) => {
      const at = e.payload.indexOf("@");
      const v = at === -1 ? e.payload : e.payload.slice(0, at);
      const arg = at === -1 ? "" : e.payload.slice(at + 1);
      if (!isView(v)) return;
      setPaletteOpen(false); // 단축키로 화면이 바뀌는데 검색창·도움말이 위에 남지 않게
      setHelpOpen(false);
      if (v === "memo" && arg) {
        openMemo(arg);
        return;
      }
      setView(v);
      if (v === "calendar" && arg) setCalendarDate(arg);
      if (v === "launcher") setLauncherFocus((n) => n + 1);
    }).catch(() => () => {});
    const onKey = (e: KeyboardEvent) => {
      // AI 화면의 터미널 안에서는 키를 claude가 받아야 한다 (창 숨김·화면 전환에 뺏기지 않게)
      const inTerm = !!(e.target as HTMLElement | null)?.closest(".term");
      if (inTerm) return;
      // 편집기가 이미 처리한 키(예: "/" 메뉴를 닫는 Esc)는 창을 숨기지 않는다
      if (e.key === "Escape" && !e.defaultPrevented) {
        void getCurrentWindow().hide();
        return;
      }
      // Ctrl+K: 어느 화면에서든 통합 검색
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      // Ctrl+/: 단축키 도움말
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key === "/") {
        e.preventDefault();
        setHelpOpen((v) => !v);
        return;
      }
      // Ctrl+1~9: 왼쪽 레일에 보이는 순서대로 화면 전환
      if (e.ctrlKey && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        const nav = NAV[Number(e.key) - 1];
        if (!nav) return;
        e.preventDefault();
        setView(nav[0]);
      }
    };
    window.addEventListener("keydown", onKey);
    // 최대화 여부에 따라 둥근 모서리·테두리를 뺀다 (최대화 창에 모서리가 남으면 어색하다)
    const win = getCurrentWindow();
    const syncMax = () => void win.isMaximized().then(setMaximized).catch(() => {});
    syncMax();
    const unResized = win.onResized(syncMax);
    return () => {
      void un.then((f) => f());
      void unResized.then((f) => f());
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  // 항상 위에 고정
  useEffect(() => {
    if (!loaded) return;
    void getCurrentWindow().setAlwaysOnTop(pinned).catch(() => {});
  }, [loaded, pinned]);

  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(clearError, 6000);
    return () => window.clearTimeout(t);
  }, [error, clearError]);

  const hide = () => void getCurrentWindow().hide();
  const toggleMax = () => void getCurrentWindow().toggleMaximize();

  // 런처의 "/" 명령
  const runCommand = (id: CommandId) => {
    if (id === "hide") return hide();
    if (id === "sync") return void useGoogle.getState().sync();
    if (id === "capture") return void captureStart("region").catch(reportError);
    if (id === "color") return void captureStart("color").catch(reportError);
    if (id === "shortcuts") return setHelpOpen(true);
    setView(id);
  };

  // 프레임이 없으므로 머리줄을 잡아 창을 옮기고, 더블클릭으로 최대화한다 (버튼 위에서는 제외)
  const onHead = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input")) return;
    if (e.detail === 2) toggleMax();
    else void getCurrentWindow().startDragging();
  };

  if (!loaded) return null;

  return (
    <div className={"dash" + (maximized ? " maximized" : "")}>
      <header className="dash-head" onMouseDown={onHead}>
        <span className="dash-logo">
          <span className="dash-logo-orb" />
          Orbit
        </span>
        <Clock />
        <button
          className="dash-head-btn dash-search-btn"
          onClick={() => setPaletteOpen(true)}
          title="메모·할 일·명령·앱 찾기 (Ctrl+K)"
          aria-label="통합 검색"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="square"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3.5 3.5" />
          </svg>
        </button>
        <TimerHeadButton onOpenTimer={() => setView("timer")} />
        <button
          className="dash-head-btn"
          onClick={() => void getCurrentWindow().minimize()}
          title="최소화"
          aria-label="최소화"
        >
          –
        </button>
        <button
          className="dash-head-btn"
          onClick={toggleMax}
          title={maximized ? "이전 크기로" : "최대화 (머리줄 더블클릭)"}
          aria-label={maximized ? "이전 크기로" : "최대화"}
        >
          {maximized ? "❐" : "▢"}
        </button>
        <button className="dash-head-btn" onClick={hide} title="닫기 (Esc) — 오브 패널의 'Orbit 열기'나 Alt+Space로 다시 열림" aria-label="닫기">
          ×
        </button>
      </header>
      <div className="dash-body">
        <nav className="dash-rail">
          {NAV.map(([v, label], i) => (
            <button
              key={v}
              className={"dash-rail-btn" + (view === v ? " on" : "") + (v === RAIL_LOW_FROM ? " low" : "")}
              onClick={() => setView(v)}
              title={i < 9 ? `${label} (Ctrl+${i + 1})` : label}
            >
              <svg
                className="dash-rail-icon"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="square"
                strokeLinejoin="miter"
                aria-hidden="true"
              >
                {ICON[v]}
              </svg>
              <span className="dash-rail-label">{label}</span>
            </button>
          ))}
        </nav>
        <main className="dash-main">
          {error && (
            <div className="error" onClick={clearError}>
              {error}
            </div>
          )}
          {view === "home" && (
            <Home
              onOpenTodos={() => setView("todo")}
              onOpenTimer={() => setView("timer")}
            />
          )}
          {view === "ai" && <TerminalView />}
          {view === "memo" && <MemoView requested={memoPath} />}
          {view === "todo" && <TodoList />}
          {view === "timer" && <TimerView />}
          {view === "calendar" && (
            <CalendarView
              initialDate={calendarDate}
              onOpenNote={openMemo}
              onOpenSettings={() => setView("settings")}
            />
          )}
          {view === "clipboard" && <ClipboardPanel layout="full" />}
          {view === "launcher" && (
            <LauncherSettings launcherFocus={launcherFocus} onLaunched={hide} onCommand={runCommand} />
          )}
          {view === "stats" && <UsageView />}
          {view === "settings" && <SettingsView onOpenLauncher={() => setView("launcher")} />}
        </main>
      </div>
      {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}
      {paletteOpen && (
        <Palette
          onClose={() => setPaletteOpen(false)}
          onOpenMemo={openMemo}
          onOpenTodos={() => setView("todo")}
          onCommand={runCommand}
          onLaunched={hide}
          shortcuts={NAV_SHORTCUTS}
        />
      )}
    </div>
  );
}
