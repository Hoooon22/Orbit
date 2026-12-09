import { useEffect, useState } from "react";
import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { listAdd, listItems, listMove, listPatch, listRemove } from "../../shared/api";
import { reportError } from "../../shared/stores/error";

// 매일 루틴: 날마다 되풀이하는 일. 체크하면 그 "루틴 날짜"(doneOn)를 적어 두고,
// 루틴 날짜가 바뀌면 doneOn이 오늘과 달라져 저절로 다시 안 한 상태가 된다(따로 초기화하지 않음).
// time("HH:MM")을 정해 두면 그 시각에 아직 안 한 루틴을 펫이 알려 준다 (Rust reminders.rs가 매 분 검사).
// note는 행의 📝 메모 창에 적은 메모로, 날이 바뀌어도 남는다.
export type Routine = { id: string; text: string; doneOn?: string; time?: string; note?: string };

// 루틴의 하루는 자정이 아니라 아침 9시에 바뀐다 (9시 전은 아직 전날로 친다)
export const RESET_HOUR = 9;
export function routineDay(now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() - RESET_HOUR);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 지금의 루틴 날짜. 창을 켜 둔 채 9시를 넘겨도 체크가 풀리게 1분마다 다시 본다
export function useRoutineDay(): string {
  const [day, setDay] = useState(() => routineDay());
  useEffect(() => {
    const t = window.setInterval(() => setDay(routineDay()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return day;
}

export const doneToday =(r: Routine, today: string) => r.doneOn === today;

type RoutineStore = {
  routines: Routine[];
  init: () => void;
  add: (text: string) => void;
  rename: (id: string, text: string) => void;
  setDone: (id: string, done: boolean) => void;
  setTime: (id: string, time: string | null) => void; // null이면 알림 끔
  setNote: (id: string, note: string | null) => void; // null이면 메모 지움
  remove: (id: string) => void;
  reorder: (dragged: string, target: string, before: boolean) => void;
};

// 할 일 스토어와 같은 방식: 진실은 디스크(.routines.json), 여기는 읽기 캐시 + 낙관적 반영
let inited = false;

export const useRoutines = create<RoutineStore>((set, get) => {
  const refresh = () =>
    listItems<Routine>("routines")
      .then((routines) => set({ routines }))
      .catch(reportError);

  // 값을 없앨 때는 null로 보낸다 (undefined는 직렬화되지 않음)
  const patch = (id: string, p: { text?: string; doneOn?: string | null; time?: string | null; note?: string | null }) => {
    const local = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v ?? undefined]));
    set({ routines: get().routines.map((r) => (r.id === id ? { ...r, ...local } : r)) });
    listPatch("routines", id, p).catch(reportError);
  };

  return {
    routines: [],

    init: () => {
      if (inited) return;
      inited = true;
      void refresh();
      void listen("routines-changed", () => void refresh());
    },

    add: (text) => {
      const t = text.trim();
      if (!t) return;
      const r: Routine = { id: crypto.randomUUID(), text: t };
      set({ routines: [...get().routines, r] });
      listAdd("routines", r).catch(reportError);
    },

    rename: (id, text) => patch(id, { text }),

    setDone: (id, done) => patch(id, { doneOn: done ? routineDay() : null }),

    setTime: (id, time) => patch(id, { time }),

    setNote: (id, note) => patch(id, { note }),

    remove: (id) => {
      set({ routines: get().routines.filter((r) => r.id !== id) });
      listRemove("routines", id).catch(reportError);
    },

    // 드래그 순서 변경: dragged를 target 앞/뒤로 옮긴다 (할 일과 같은 방식)
    reorder: (dragged, target, before) => {
      if (dragged === target) return;
      const prev = get().routines;
      const item = prev.find((r) => r.id === dragged);
      if (!item) return;
      const without = prev.filter((r) => r.id !== dragged);
      const ti = without.findIndex((r) => r.id === target);
      if (ti === -1) return;
      const at = before ? ti : ti + 1;
      without.splice(at, 0, item);
      set({ routines: without });
      // Rust 커맨드는 "이 항목 앞으로"만 받으므로 뒤로 놓을 때는 다음 항목 앞으로 바꿔 보낸다
      listMove("routines", dragged, without[at + 1]?.id ?? null).catch(reportError);
    },
  };
});
