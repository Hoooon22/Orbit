import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { assistantClear, assistantNew, assistantSend, assistantState, assistantStop } from "../../shared/api";
import type { AssistantView } from "../../shared/api";

type AssistantStore = {
  view: AssistantView | null; // null이면 아직 못 읽음
  streaming: string; // 지금 받는 중인 답 (끝나면 view.messages로 들어가고 비워진다)
  failure: string; // 보내기·새 대화 요청 자체가 거부됐을 때 (답하는 도중의 오류는 view.error)
  init: () => void;
  send: (text: string) => void;
  stop: () => void;
  newChat: () => void;
  clear: () => void;
};

// 대화는 Rust(assistant.rs)가 들고 있다. 여기는 화면용 캐시로, assistant-changed가 오면 다시 읽는다.
let inited = false;

export const useAssistant = create<AssistantStore>((set, get) => {
  const fail = (e: unknown) => set({ failure: String(e) });
  const refresh = () =>
    assistantState()
      .then((view) => set({ view, streaming: "" }))
      .catch(fail);

  return {
    view: null,
    streaming: "",
    failure: "",

    init: () => {
      if (inited) return;
      inited = true;
      void refresh();
      void listen("assistant-changed", () => void refresh());
      void listen<string>("assistant-delta", (e) => set({ streaming: get().streaming + e.payload }));
    },

    send: (text) => {
      set({ failure: "" });
      assistantSend(text).catch(fail);
    },
    stop: () => {
      assistantStop().catch(fail);
    },
    newChat: () => {
      set({ failure: "" });
      assistantNew().catch(fail);
    },
    clear: () => {
      set({ failure: "" });
      assistantClear().catch(fail);
    },
  };
});
