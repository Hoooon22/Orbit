import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { readSettings, updateSettings, writeSettings } from "../api";
import type { Settings } from "../api";
import { reportError } from "./error";

export const DEFAULT_SETTINGS: Settings = {
  theme: "dark",
  memoTheme: "auto",
  pinned: false,
  fontSize: 14,
  memoSideWidth: 240,
  orbVisible: true,
  orbOpacity: 1,
  orbX: null,
  petKind: "pico",
  petSize: "medium",
  petWander: "normal",
  clipboardEnabled: true,
  shortcutQuickMemo: "ctrl+alt+m",
  shortcutLauncher: "alt+space",
  shortcutAssistant: "ctrl+alt+o",
  panelPinned: false,
  googleHiddenTitles: [],
  usageEnabled: true,
  shortcutCapture: "ctrl+alt+c",
  shortcutColorPick: "",
  meetingModeEnabled: false,
  backupDir: null,
  lastBackupAt: null,
};

type SettingsStore = {
  settings: Settings;
  loaded: boolean;
  init: () => Promise<void>;
  update: (patch: Partial<Settings>) => void;
};

// 테마는 html[data-theme]로 내려 CSS 변수를 바꾼다. localStorage에도 같은 값을 남겨
// index.html이 첫 페인트 전에 미리 적용할 수 있게 한다 (반대 색이 번쩍이는 것 방지).
function applyTheme(theme: Settings["theme"]) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("theme", theme);
  } catch {
    // 저장 못 해도 동작에는 지장 없음
  }
}

// 설정 파일이 없을 때(첫 실행)의 시작값. 테마는 localStorage에 남은 값을 따른다.
function importLegacy(): Settings {
  const s = { ...DEFAULT_SETTINGS };
  if (localStorage.getItem("theme") === "light") s.theme = "light";
  return s;
}

// 저장은 바뀐 필드만 모아 300ms 뒤 한 번에 보낸다 (사이드바 드래그·탭 전환처럼 잦은 변경 대비).
// 창마다 스토어가 따로 있으므로 전체를 쓰지 않고 patch만 보내 다른 창의 변경을 지우지 않는다.
let pending: Partial<Settings> = {};
let saveTimer: number | undefined;
function flush() {
  if (saveTimer !== undefined) {
    window.clearTimeout(saveTimer);
    saveTimer = undefined;
  }
  if (Object.keys(pending).length === 0) return;
  const patch = pending;
  pending = {};
  updateSettings(patch).catch(reportError);
}

let inited = false;

export const useSettings = create<SettingsStore>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,

  init: async () => {
    if (inited) return;
    inited = true;
    // 읽기 실패(앱이 아직 준비 중 등)는 "파일 없음"과 다르다 — 기본값을 써서 설정을 덮지 않고 잠시 뒤 다시 읽는다
    let s: Settings | null = null;
    let failed = false;
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        s = await readSettings();
        failed = false;
        break;
      } catch (e) {
        failed = true;
        if (attempt === 9) reportError(e);
        await new Promise((r) => window.setTimeout(r, 300));
      }
    }
    if (!s) {
      s = importLegacy();
      if (!failed) writeSettings(s).catch(reportError);
    }
    set({ settings: s, loaded: true });
    applyTheme(s.theme);

    // 다른 창이 바꾼 설정 따라가기. 이 창에서 아직 안 보낸 변경은 그 위에 다시 얹는다.
    void listen("settings-changed", () => {
      readSettings()
        .then((next) => {
          if (!next) return;
          const merged = { ...next, ...pending };
          set({ settings: merged });
          applyTheme(merged.theme);
        })
        .catch(() => {});
    });
    // 종료 직전 미저장분 기록 (Rust가 app-quitting 후 700ms 기다린다)
    void listen("app-quitting", flush);
  },

  update: (patch) => {
    const next = { ...get().settings, ...patch };
    set({ settings: next });
    if (patch.theme !== undefined) applyTheme(next.theme);
    pending = { ...pending, ...patch };
    if (saveTimer !== undefined) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flush, 300);
  },
}));
