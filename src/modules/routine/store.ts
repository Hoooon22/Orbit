import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { listAdd, listItems, listPatch, listRemove } from "../../shared/api";
import { todayStr } from "../../shared/dates";
import { reportError } from "../../shared/stores/error";

// 매일 루틴: 날마다 되풀이하는 일. 체크하면 그날 날짜(doneOn)를 적어 두고,
// 날짜가 바뀌면 doneOn이 오늘과 달라져 저절로 다시 안 한 상태가 된다(따로 초기화하지 않음).
export type Routine = { id: string; text: string; doneOn?: string };

export const doneToday = (r: Routine, today: string) => r.doneOn === today;

type RoutineStore = {
  routines: Routine[];
  init: () => void;
  add: (text: string) => void;
  rename: (id: string, text: string) => void;
  setDone: (id: string, done: boolean) => void;
  remove: (id: string) => void;
};

// 할 일 스토어와 같은 방식: 진실은 디스크(.routines.json), 여기는 읽기 캐시 + 낙관적 반영
let inited = false;

export const useRoutines = create<RoutineStore>((set, get) => {
  const refresh = () =>
    listItems<Routine>("routines")
      .then((routines) => set({ routines }))
      .catch(reportError);

  // 값을 없앨 때는 null로 보낸다 (undefined는 직렬화되지 않음)
  const patch = (id: string, p: { text?: string; doneOn?: string | null }) => {
    set({
      routines: get().routines.map((r) =>
        r.id === id ? { ...r, ...p, doneOn: p.doneOn === null ? undefined : (p.doneOn ?? r.doneOn) } : r,
      ),
    });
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

    setDone: (id, done) => patch(id, { doneOn: done ? todayStr() : null }),

    remove: (id) => {
      set({ routines: get().routines.filter((r) => r.id !== id) });
      listRemove("routines", id).catch(reportError);
    },
  };
});
