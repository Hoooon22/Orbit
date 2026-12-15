import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { dragProbe, hidePanel, showDashboard } from "../../shared/api";
import { useSettings } from "../../shared/stores/settings";
import { reportError } from "../../shared/stores/error";
import { useAssistant } from "../../modules/assistant/store";

// 처음 열었을 때 입력 막대 위에 뜨는 말 걸기 예시 (누르면 그대로 보낸다)
const STARTERS = ["오늘 할 일 알려 줘", "이번 주 일정 알려 줘"];

// 오르빗의 답에서 **굵게**와 `코드`만 꾸민다 (줄바꿈·목록은 pre-wrap으로 그대로 보인다)
function rich(text: string): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((part, i) => {
    if (part.startsWith("**") && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>;
    return part;
  });
}

// 펫을 클릭하면 옆에 뜨는 패널 = 비서 "오르빗"과의 채팅. 창은 투명하고, 맨 아래에 입력 막대가 뜬 뒤
// 말을 걸면 그 위로 말풍선이 쌓인다. 대화는 Rust(assistant.rs)가 들고 있어 패널을 닫았다 열어도 이어지고,
// "새 대화"나 30분 무응답이면 요약되어 비서/대화 폴더에 남는다. 다른 곳을 클릭하면 Rust가 패널을 숨긴다.
export default function PanelApp() {
  const loaded = useSettings((s) => s.loaded);
  const view = useAssistant((s) => s.view);
  const streaming = useAssistant((s) => s.streaming);
  const failure = useAssistant((s) => s.failure);
  const pinned = useSettings((s) => s.settings.panelPinned);
  const [open, setOpen] = useState(false); // 창이 떠 있는지 (Rust가 panel-changed로 알려 준다)
  const [draft, setDraft] = useState("");
  const [pick, setPick] = useState(0); // "/" 명령 목록에서 고른 줄
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const input = useRef<HTMLTextAreaElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void useSettings.getState().init();
    useAssistant.getState().init();
  }, []);

  // Esc로 닫기 (입력창이 stopPropagation으로 막지 않았을 때만).
  // 패널이 뜰 때마다 입력 막대가 톡 튀어나오고 커서가 들어간다
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hidePanel().catch(reportError);
    };
    const onFocus = () => {
      input.current?.focus();
      // 고정 중에는 다른 창을 오갈 때마다 포커스가 돌아오므로 튀어나오는 움직임을 되풀이하지 않는다
      if (pinnedRef.current) return;
      bar.current?.animate(
        [{ opacity: 0, transform: "translateY(14px) scale(0.94)" }, { opacity: 1, transform: "none" }],
        { duration: 260, easing: "cubic-bezier(0.2, 0.9, 0.3, 1.2)" },
      );
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  useEffect(() => {
    const un = listen<boolean>("panel-changed", (e) => setOpen(e.payload));
    return () => void un.then((f) => f());
  }, []);

  // 고정 중: 창은 투명해도 그 자리의 클릭을 다 받아 뒤 프로그램을 가린다. 그래서 커서가 말풍선·막대·버튼
  // 위에 있을 때만 클릭을 받고, 빈 곳에서는 뒤로 통과시킨다. 통과 중에는 마우스 이벤트가 오지 않으므로
  // 커서 위치를 Rust에 물어 판정한다 (창은 떠 있는 동안 움직이지 않으니 위치·배율은 한 번만 읽는다).
  useEffect(() => {
    const win = getCurrentWindow();
    if (!pinned || !open) return;
    let stopped = false;
    let ignoring = false;
    let timer: number | undefined;
    void Promise.all([win.outerPosition(), win.scaleFactor()]).then(([pos, scale]) => {
      if (stopped) return;
      timer = window.setInterval(() => {
        dragProbe()
          .then(([cx, cy]) => {
            const el = document.elementFromPoint((cx - pos.x) / scale, (cy - pos.y) / scale);
            const over = !!el?.closest(".chat-msg, .chat-bar, .chat-cmds, button");
            if (stopped || over !== ignoring) return;
            ignoring = !over;
            return win.setIgnoreCursorEvents(ignoring);
          })
          .catch(() => {});
      }, 80);
    });
    return () => {
      stopped = true;
      window.clearInterval(timer);
      win.setIgnoreCursorEvents(false).catch(() => {});
    };
  }, [pinned, open]);

  // 새 글이 오면 맨 아래로
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [view, streaming]);

  // 입력창은 적은 만큼 자란다 (CSS max-height까지)
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft, view]);

  if (!loaded || !view) return null;

  const busy = view.busy;
  const error = view.error ?? failure;
  const empty = view.messages.length === 0 && !busy;
  const send = (text: string) => {
    if (!text.trim() || busy) return;
    useAssistant.getState().send(text.trim());
    setDraft("");
  };
  const openDashboard = (target?: string) => {
    hidePanel().catch(reportError);
    showDashboard(target).catch(reportError);
  };
  // "/"로 시작하면 빠른 명령. 적는 대로 걸러 입력 막대 위에 보여 주고, Tab으로 완성·Enter로 실행한다
  const commands: { name: string; hint: string; run: () => void }[] = [
    { name: "clear", hint: "대화 지우기 (요약을 남기지 않음)", run: () => useAssistant.getState().clear() },
    { name: "new", hint: "새 대화 (지금 대화는 요약 메모로 남김)", run: () => useAssistant.getState().newChat() },
    { name: "today", hint: "오늘 할 일·일정 묻기", run: () => send("오늘 할 일과 일정 알려 줘") },
    { name: "week", hint: "이번 주 일정 묻기", run: () => send("이번 주 일정 알려 줘") },
    { name: "pin", hint: pinned ? "고정 풀기" : "채팅 고정", run: () => useSettings.getState().update({ panelPinned: !pinned }) },
    { name: "open", hint: "Orbit 창 열기", run: () => openDashboard() },
    { name: "memo", hint: "Orbit 창의 메모 열기", run: () => openDashboard("memo") },
    { name: "todo", hint: "Orbit 창의 할 일 열기", run: () => openDashboard("todo") },
    { name: "settings", hint: "설정 열기", run: () => openDashboard("settings") },
  ];
  const matches = /^\/\S*$/.test(draft) ? commands.filter((c) => c.name.startsWith(draft.slice(1).toLowerCase())) : [];
  const picked = Math.min(pick, matches.length - 1);
  const runCommand = (c: (typeof commands)[number]) => {
    setDraft("");
    c.run();
    input.current?.focus();
  };
  // 말풍선도 막대도 아닌 빈 곳(비쳐 보이는 곳)을 누르면 닫는다. 고정 중에는 닫지 않는다
  const closeOnBackdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget && !pinned) hidePanel().catch(reportError);
  };

  return (
    <div className="panel" onMouseDown={closeOnBackdrop}>
      <button
        className={"chat-pin" + (pinned ? " on" : "")}
        onClick={() => useSettings.getState().update({ panelPinned: !pinned })}
        title={pinned ? "고정 해제 (다른 곳을 누르면 닫힘)" : "고정 (다른 곳을 눌러도 안 닫힘)"}
        aria-label="채팅 고정"
        aria-pressed={pinned}
      >
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5.5 2h5l-.7 4.2 2.2 2.3H4l2.2-2.3L5.5 2zM8 8.5V14" />
        </svg>
      </button>
      <div className="chat-log" ref={log} onMouseDown={closeOnBackdrop}>
        {!view.configured && (
          <div className="chat-msg assistant">
            <div className="chat-text">저와 이야기하려면 Claude API 키가 필요해요. 설정에 넣어 주세요.</div>
          </div>
        )}
        {view.messages.map((m, i) => (
          <div key={i} className={"chat-msg " + m.role}>
            {m.tools.length > 0 && (
              <div className="chat-tools">
                {m.tools.map((t, j) => (
                  <span key={j} className="chat-tool">
                    {t}
                  </span>
                ))}
              </div>
            )}
            {m.text && <div className="chat-text">{m.role === "assistant" ? rich(m.text) : m.text}</div>}
          </div>
        ))}
        {busy && (
          <div className="chat-msg assistant">
            {streaming ? (
              <div className="chat-text">{rich(streaming)}</div>
            ) : (
              <div className="chat-dots" aria-label="답하는 중">
                <i />
                <i />
                <i />
              </div>
            )}
          </div>
        )}
        {error && <div className="chat-msg error">⚠ {error}</div>}
      </div>
      <div className="chat-chips" onMouseDown={closeOnBackdrop}>
        {!view.configured ? (
          <button onClick={() => openDashboard("settings")}>설정에서 키 넣기 ›</button>
        ) : empty ? (
          STARTERS.map((s) => (
            <button key={s} onClick={() => send(s)}>
              {s}
            </button>
          ))
        ) : (
          <button
            disabled={busy}
            onClick={() => useAssistant.getState().newChat()}
            title="지금 대화를 요약해 메모(비서/대화)로 남기고 새로 시작"
          >
            새 대화
          </button>
        )}
        <span className="spacer" />
        <button onClick={() => openDashboard()} title="Orbit 창 (Alt+Space)">
          Orbit 열기 ›
        </button>
      </div>
      {matches.length > 0 && (
        <div className="chat-cmds">
          {matches.map((c, i) => (
            <button key={c.name} className={i === picked ? "on" : ""} onMouseEnter={() => setPick(i)} onClick={() => runCommand(c)}>
              <b>/{c.name}</b>
              <span>{c.hint}</span>
            </button>
          ))}
        </div>
      )}
      <div className={"chat-bar" + (busy ? " busy" : "")} ref={bar}>
        <span className="dash-logo-orb" />
        <textarea
          ref={input}
          value={draft}
          rows={1}
          placeholder="오르빗에게 말하기  ( / 로 명령 )"
          spellCheck={false}
          autoFocus
          onChange={(e) => {
            setDraft(e.target.value);
            setPick(0);
          }}
          onKeyDown={(e) => {
            if (matches.length > 0) {
              if (e.key === "Tab") {
                e.preventDefault();
                setDraft("/" + matches[picked].name);
                return;
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setPick((picked + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                runCommand(matches[picked]);
                return;
              }
            }
            // 한글 조합 중의 Enter는 글자 확정이지 전송이 아니다. Shift+Enter는 줄바꿈
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(draft);
            }
            if (e.key === "Escape" && draft) {
              e.stopPropagation(); // 입력이 있으면 패널을 닫지 않고 입력만 비운다
              setDraft("");
            }
          }}
        />
        {busy ? (
          <button className="chat-send stop" onClick={() => useAssistant.getState().stop()} title="답을 멈춤" aria-label="중지">
            ■
          </button>
        ) : (
          <button className="chat-send" onClick={() => send(draft)} disabled={!draft.trim()} title="보내기 (Enter)" aria-label="보내기">
            ↑
          </button>
        )}
      </div>
    </div>
  );
}
