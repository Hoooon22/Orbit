import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { hidePanel, showDashboard } from "../../shared/api";
import { useSettings } from "../../shared/stores/settings";
import { reportError } from "../../shared/stores/error";
import { useAssistant } from "../../modules/assistant/store";

// 오르빗의 답에서 **굵게**와 `코드`만 꾸민다 (줄바꿈·목록은 pre-wrap으로 그대로 보인다)
function rich(text: string): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((part, i) => {
    if (part.startsWith("**") && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>;
    return part;
  });
}

// 펫을 클릭하면 옆에 뜨는 패널 = 비서 "오르빗"과의 채팅. 대화는 Rust(assistant.rs)가 들고 있어
// 패널을 닫았다 열어도 이어지고, "새 대화"나 30분 무응답이면 요약되어 비서/대화 폴더에 남는다.
// 다른 곳을 클릭하면 Rust가 패널을 숨긴다.
export default function PanelApp() {
  const loaded = useSettings((s) => s.loaded);
  const view = useAssistant((s) => s.view);
  const streaming = useAssistant((s) => s.streaming);
  const failure = useAssistant((s) => s.failure);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void useSettings.getState().init();
    useAssistant.getState().init();
  }, []);

  // Esc로 닫기 (입력창이 stopPropagation으로 막지 않았을 때만). 패널이 뜰 때마다 입력창에 커서
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hidePanel().catch(reportError);
    };
    const onFocus = () => input.current?.focus();
    window.addEventListener("keydown", onKey);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // 새 글이 오면 맨 아래로
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [view, streaming]);

  const openDashboard = (target?: string) => {
    hidePanel().catch(reportError);
    showDashboard(target).catch(reportError);
  };

  if (!loaded || !view) return null;

  const busy = view.busy;
  const error = view.error ?? failure;
  const submit = () => {
    const text = draft.trim();
    if (!text || busy) return;
    useAssistant.getState().send(text);
    setDraft("");
  };

  return (
    <div className="panel">
      <header className="panel-head">
        <span className="dash-logo">
          <span className="dash-logo-orb" />
          오르빗
        </span>
        <span className="panel-head-actions">
          <button
            className="panel-open"
            disabled={busy || view.messages.length === 0}
            onClick={() => useAssistant.getState().newChat()}
            title="지금 대화를 요약해 메모(비서/대화)로 남기고 새로 시작"
          >
            새 대화
          </button>
          <button className="panel-open" onClick={() => openDashboard()} title="Orbit 창 (Alt+Space)">
            Orbit 열기 ›
          </button>
        </span>
        <button className="dash-head-btn" onClick={() => hidePanel().catch(reportError)} title="닫기 (Esc)" aria-label="닫기">
          ×
        </button>
      </header>
      <div className="panel-body chat-log">
        {view.messages.length === 0 && !busy && (
          <div className="chat-empty">
            {view.configured ? (
              <>
                <p>무엇을 도와드릴까요?</p>
                <small>"내일 3시 회의 할 일로 넣어 줘" · "이번 주 일정 알려 줘" · "지난 회의 메모 찾아 줘"</small>
              </>
            ) : (
              <>
                <p>오르빗을 쓰려면 Claude API 키가 필요합니다.</p>
                <button className="chat-setup" onClick={() => openDashboard("settings")}>
                  설정에서 키 넣기 ›
                </button>
              </>
            )}
          </div>
        )}
        {view.messages.map((m, i) => (
          <div key={i} className={"chat-msg " + m.role}>
            {m.tools.map((t, j) => (
              <span key={j} className="chat-tool">
                {t}
              </span>
            ))}
            {m.text && <div className="chat-text">{m.role === "assistant" ? rich(m.text) : m.text}</div>}
          </div>
        ))}
        {busy && (
          <div className="chat-msg assistant">
            <div className="chat-text">{streaming ? rich(streaming) : <span className="chat-wait">…</span>}</div>
          </div>
        )}
        {error && <div className="chat-error">⚠ {error}</div>}
        <div ref={bottom} />
      </div>
      <div className="chat-input">
        <textarea
          ref={input}
          value={draft}
          rows={2}
          placeholder="오르빗에게 말하기 (Enter 전송, Shift+Enter 줄바꿈)"
          spellCheck={false}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // 한글 조합 중의 Enter는 글자 확정이지 전송이 아니다
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
            if (e.key === "Escape" && draft) {
              e.stopPropagation(); // 입력이 있으면 패널을 닫지 않고 입력만 비운다
              setDraft("");
            }
          }}
        />
        {busy ? (
          <button onClick={() => useAssistant.getState().stop()} title="답을 멈춤">
            중지
          </button>
        ) : (
          <button onClick={submit} disabled={!draft.trim()}>
            전송
          </button>
        )}
      </div>
    </div>
  );
}
