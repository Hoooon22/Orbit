import { invoke } from "@tauri-apps/api/core";

export type TreeNode = {
  name: string;
  path: string; // 노트 루트 기준 상대 경로, "/" 구분
  isDir: boolean;
  modified?: number; // 마지막 수정 시각 (epoch ms). 메모 파일에만 있다
  children?: TreeNode[];
};

export type NoteTimes = { created?: number; modified?: number };

export const QUICK_MEMO = "QuickMemo.md";

// 노트 루트 절대 경로 (이미지 asset 주소용). 폴더 위치는 Rust가 정한다.
export const dataRoot = () => invoke<string>("data_root");
export const openDataRoot = () => invoke<void>("open_data_root");

export const listTree = () => invoke<TreeNode[]>("list_tree");
export const readNote = (path: string) => invoke<string>("read_note", { path });
export const noteTimes = (path: string) => invoke<NoteTimes>("note_times", { path });
export const writeNote = (path: string, content: string) =>
  invoke<void>("write_note", { path, content });
export const createNote = (dir: string) => invoke<string>("create_note", { dir });
// 메모 안의 하위 페이지: 부모와 같은 이름의 형제 폴더에 "새 페이지.md"를 만들고 상대 경로를 돌려준다
export const createSubpage = (parent: string) => invoke<string>("create_subpage", { parent });
export const createFolder = (dir: string) => invoke<string>("create_folder", { dir });
export const renameEntry = (path: string, newName: string) =>
  invoke<string>("rename_entry", { path, newName });
export const moveEntry = (path: string, dir: string) => invoke<string>("move_entry", { path, dir });
// 드래그 순서 변경: dir의 표시 순서에서 (옮기는 항목 제외) index 위치로 삽입
export const reorderEntry = (path: string, dir: string, index: number) =>
  invoke<string>("reorder_entry", { path, dir, index });
export const deleteEntry = (path: string) => invoke<void>("delete_entry", { path });
export const restoreEntry = (path: string) => invoke<void>("restore_entry", { path });

export type SearchHit = { path: string; name: string; snippet: string };
export const searchNotes = (query: string) => invoke<SearchHit[]>("search_notes", { query });

// 빠른 메모 내용을 지정 폴더에 새 메모로 저장하고, 빠른 메모에는 rest만 남긴다
export const saveQuickMemo = (dir: string, name: string, content: string, rest: string) =>
  invoke<string>("save_quick_memo", { dir, name, content, rest });

// 빠른 메모 내용을 기존 메모 끝에 이어 붙이고, 빠른 메모에는 rest만 남긴다
export const appendQuickMemo = (path: string, block: string, rest: string) =>
  invoke<void>("append_quick_memo", { path, block, rest });

// 붙여넣은 이미지를 .assets 폴더에 저장하고 상대 경로를 돌려받는다
export const saveImage = (data: number[], ext: string) =>
  invoke<string>("save_image", { data, ext });

export type Todo = {
  id: string;
  text: string;
  done: boolean;
  start?: string; // YYYY-MM-DD
  end?: string;
  time?: string; // HH:MM — 마감일(end ?? start)의 시각
  remindAt?: number; // epoch ms. 없으면 알림 없음. Rust 스케줄러가 이 값만 본다
  kind?: "later"; // "기억해야 할 일"(장기). 없으면 "당장 할 일"
  note?: string; // 행의 📝 메모 창에 적은 메모
};

// 일정. 할 일과 달리 완료가 없고 날짜 범위·반복이 있어 따로 둔다 (.events.json)
export type CalEvent = {
  id: string;
  title: string;
  date: string; // YYYY-MM-DD 시작일
  endDate?: string; // 여러 날에 걸치면 마지막 날
  time?: string; // HH:MM. 없으면 종일
  endTime?: string;
  repeat?: "yearly"; // 생일·기념일. 매년 같은 날
  note?: string; // 연결 메모 상대 경로
  updatedAt?: number;
  color?: string; // 캘린더 색 (구글 일정)
  google?: { account: string; calendar: string }; // 구글에서 온 읽기 전용 일정
};

// 홈의 작업 타이머 (.timers.json). 돌고 있으면 startedAt이 있고, 보이는 시간은 elapsed + (지금 - startedAt).
// 시작 시각만 저장하므로 화면을 떠나거나 앱을 껐다 켜도 이어서 센다.
export type WorkTimer = { id: string; name: string; elapsed: number; startedAt?: number };
// 홈의 작업 기록 (.worklog.json). "제목 : 총시간(h)"을 직접 적는 목록. note는 메모 버튼의 팝업에 적은 글
export type WorkLogItem = { id: string; title: string; hours: number; note?: string };

// 구글 캘린더 연동 (Rust google.rs). 토큰은 Rust만 다루고 프런트는 상태·일정만 본다
export type GCalendar = { id: string; summary: string; color: string | null; enabled: boolean };
export type GoogleStatus = {
  configured: boolean; // 클라이언트 ID·비밀번호가 들어 있는지
  accounts: { email: string; calendars: GCalendar[] }[];
  lastSync: number | null;
  error: string | null;
};
export type GEvent = {
  id: string;
  title: string;
  date: string;
  endDate: string | null;
  time: string | null;
  endTime: string | null;
  account: string;
  calendar: string;
  color: string | null;
};
export const googleStatus = () => invoke<GoogleStatus>("google_status");
export const googleSetClient = (clientId: string, clientSecret: string) =>
  invoke<void>("google_set_client", { clientId, clientSecret });
export const googleConnect = () => invoke<string>("google_connect"); // 브라우저 로그인 → 이메일
export const googleDisconnect = (email: string) => invoke<void>("google_disconnect", { email });
export const googleSetCalendarEnabled = (email: string, calendarId: string, enabled: boolean) =>
  invoke<void>("google_set_calendar_enabled", { email, calendarId, enabled });
export const googleSync = () => invoke<number>("google_sync");
export const googleEvents = () => invoke<GEvent[]>("google_events");

// 울린 뒤 아직 닫지 않은 리마인더 (Rust reminders.rs)
export type Fired = { id: string; text: string; remindAt: number; missed: boolean };
export const checkReminders = () => invoke<Fired[]>("check_reminders");
export const dismissReminder = (id: string) => invoke<void>("dismiss_reminder", { id });

// 회의 모드 (Rust meeting.rs). 지금 진행 중인 일정. 바뀌면 "meeting-changed"(Meeting | null)가 온다
export type Meeting = { id: string; title: string; endLabel: string };
export const meetingStatus = () => invoke<Meeting | null>("meeting_status");

// 클립보드 히스토리 (Rust clipboard.rs, %LOCALAPPDATA%\...\clipboard.json)
export type ClipItem = { id: string; text: string; copiedAt: number; pinned: boolean; count: number };
export const clipboardHistory = () => invoke<ClipItem[]>("clipboard_history");
export const clipboardCopy = (id: string) => invoke<void>("clipboard_copy", { id });
export const clipboardPin = (id: string, pinned: boolean) =>
  invoke<void>("clipboard_pin", { id, pinned });
export const clipboardRemove = (id: string) => invoke<void>("clipboard_remove", { id });
export const clipboardClear = () => invoke<void>("clipboard_clear");

// 퀵 런처 (Rust launcher.rs). 시작 메뉴 바로가기 + 직접 추가한 항목
export type LaunchItem = {
  id: string;
  name: string;
  target: string;
  kind: "app" | "url" | "folder";
  hint?: string;
  custom: boolean;
};
export type Usage = { count: number; lastUsed: number };
export type LauncherData = { items: LaunchItem[]; usage: Record<string, Usage> };
export const launcherItems = () => invoke<LauncherData>("launcher_items");
export const launcherRescan = () => invoke<number>("launcher_rescan");
export const launch = (id: string) => invoke<void>("launch", { id });
export const launcherAddCustom = (name: string, target: string) =>
  invoke<LaunchItem>("launcher_add_custom", { name, target });
export const launcherRemoveCustom = (id: string) =>
  invoke<void>("launcher_remove_custom", { id });

// AI 화면의 내장 터미널 (Rust term.rs). 노트 루트에서 claude를 띄운 셸 하나를 앱 전체가 함께 쓴다.
// 출력은 "term-output"(문자열), 세션이 끝나면 "term-exit" 이벤트로 온다.
export const termStart = (cols: number, rows: number) =>
  invoke<void>("term_start", { cols, rows });
export const termWrite = (data: string) => invoke<void>("term_write", { data });
export const termResize = (cols: number, rows: number) =>
  invoke<void>("term_resize", { cols, rows });

// 오르빗 비서 (Rust assistant.rs). 펫 패널의 채팅. 대화는 Rust가 들고 Claude API를 부른다.
// 답이 오는 동안 글자는 "assistant-delta"(문자열)로, 대화·상태가 바뀌면 "assistant-changed"가 온다.
export type AssistantMsg = { role: "user" | "assistant"; text: string; tools: string[] }; // tools: 쓴 도구 한 줄씩
export type AssistantView = {
  messages: AssistantMsg[];
  busy: boolean;
  configured: boolean; // API 키가 있는지
  model: string;
  error: string | null;
};
export const assistantState = () => invoke<AssistantView>("assistant_state");
export const assistantSend = (text: string) => invoke<void>("assistant_send", { text });
export const assistantStop = () => invoke<void>("assistant_stop");
// 지금 대화를 요약해 비서/대화 폴더에 남기고 비운다
export const assistantNew = () => invoke<void>("assistant_new");
export const assistantClear = () => invoke<void>("assistant_clear"); // 요약 없이 버림
// 넘기지 않은 값은 그대로. 키는 Rust만 들고 있고 프런트로 돌아오지 않는다
export const assistantSetConfig = (config: { apiKey?: string; model?: string }) =>
  invoke<void>("assistant_set_config", config);

// 설정의 전역 단축키를 다시 등록한다. 실패하면 어느 키가 안 됐는지 메시지로 거부된다
export const applyShortcuts = () => invoke<void>("apply_shortcuts");

// 자리 비움 (Rust idle.rs). 마지막 입력 이후 초. 5분을 넘는 순간과 돌아온 순간 "idle-changed"가 온다
export type IdleChange = { idle: boolean; seconds: number };
export const idleSeconds = () => invoke<number>("idle_seconds");

// 앱 사용 시간 (Rust usage.rs, %LOCALAPPDATA%\...\usage.json). 날짜 오름차순, 최근 30일
export type DayUsage = { date: string; apps: Record<string, number>; idle: number }; // 초
export const usageHistory = () => invoke<DayUsage[]>("usage_history");

// 영역 캡처·색상 추출 (Rust capture.rs). 커서가 있는 모니터를 찍은 뒤 오버레이 창을 띄운다.
// 영역은 클립보드에 그림으로 올라가고 "capture-done"이, 색은 #RRGGBB 텍스트로 올라가고 "color-picked"가 온다
export type CaptureMode = "region" | "color";
export type CaptureDone = { width: number; height: number }; // 물리 px
export const captureStart = (mode: CaptureMode) => invoke<void>("capture_start", { mode });
// 아래 넷은 오버레이 창만 부른다
export const captureMode = () => invoke<CaptureMode>("capture_mode");
export const captureShot = () => invoke<ArrayBuffer>("capture_shot"); // 스냅샷 PNG
export const captureRegion = (x: number, y: number, w: number, h: number) =>
  invoke<void>("capture_region", { x, y, w, h }); // 오버레이 CSS px
export const captureColor = (hex: string) => invoke<void>("capture_color", { hex });
export const captureCancel = () => invoke<void>("capture_cancel");
// 마지막 캡처를 .assets에 저장하고 상대 경로를 받는다 (한 번 가져가면 비워진다)
export const captureSaveImage = () => invoke<string>("capture_save_image");

// 로그인 시 자동 시작
export const autostartEnabled = () => invoke<boolean>("autostart_enabled");
export const setAutostart = (enabled: boolean) => invoke<void>("set_autostart", { enabled });

// 노트 루트의 JSON 목록 파일(.todos.json 등)을 항목 단위로 고친다.
// 변경이 끝나면 Rust가 "<name>-changed"를 모든 창에 보낸다.
export type ListName = "todos" | "events" | "timers" | "worklog" | "routines";
export const listItems = <T>(name: ListName) => invoke<T[]>("list_items", { name });
export const listAdd = (name: ListName, item: object) => invoke<void>("list_add", { name, item });
// patch에서 null인 필드는 지워진다 (undefined는 직렬화되지 않으므로 null로 보낼 것)
export const listPatch = (name: ListName, id: string, patch: object) =>
  invoke<void>("list_patch", { name, id, patch });
export const listRemove = (name: ListName, id: string) =>
  invoke<void>("list_remove", { name, id });
// id 항목을 before 앞으로 (null이면 맨 뒤로)
export const listMove = (name: ListName, id: string, before: string | null) =>
  invoke<void>("list_move", { name, id, before });

// 창 전체 반투명 (0.2~1.0) — 호출한 창에 적용
export const setWindowOpacity = (opacity: number) =>
  invoke<void>("set_window_opacity", { opacity });

export const setOrbVisible = (visible: boolean) =>
  invoke<void>("set_orb_visible", { visible });
// 오브를 주 모니터 오른쪽 아래로 되돌리고 보이게 (화면 밖으로 나갔을 때)
export const resetOrbPosition = () => invoke<void>("reset_orb_position");
// 펫 크기 변경: 창을 논리 크기(width, height)로, 아래-가운데 고정, y는 바닥
export const resizeOrb = (width: number, height: number) =>
  invoke<void>("resize_orb", { width, height });
// 오브 창 위치·크기(물리)를 한 번에. 산산조각 동안 작업 영역 전체로 넓혔다가 되돌린다
export const setOrbBounds = (x: number, y: number, width: number, height: number) =>
  invoke<void>("set_orb_bounds", { x, y, width, height });
// 드래그 중 폴링: [커서 x, y (물리), 왼쪽 버튼 눌림]
export const dragProbe = () => invoke<[number, number, boolean]>("drag_probe");
// 말풍선: 오브 창을 옆으로 넓힌다(어느 쪽에 그릴지 돌려줌) / 원래 폭으로
export type BubbleSide = "left" | "right";
export const expandOrb = () => invoke<BubbleSide>("expand_orb");
export const collapseOrb = (side: BubbleSide) => invoke<void>("collapse_orb", { side });
// 펫 옆 패널 창: 펫 클릭으로 토글, 포커스를 잃으면 Rust가 숨김
export const openPanel = () => invoke<void>("open_panel");
export const togglePanel = () => invoke<void>("toggle_panel");
export const hidePanel = () => invoke<void>("hide_panel");
// 펫 캐릭터·크기·돌아다니기 (설정값. 목록은 windows/orb/pet/catalog.ts)
export type PetKind = "pico" | "mofu" | "sprout" | "nova" | "mochi";
export type PetSize = "small" | "medium" | "large";
export type PetWander = "off" | "low" | "normal" | "high";
// Orbit 창. view: "home" | "memo[@경로]" | "todo" | "timer" | "calendar[@YYYY-MM-DD]" | "clipboard" | "launcher" | "settings"
export const showDashboard = (view?: string) =>
  invoke<void>("show_dashboard", { view: view ?? null });
export const toggleDashboard = () => invoke<void>("toggle_dashboard");

// 즐겨찾기한 메모의 상대경로 목록 (배열 순서 = 표시 순서)
export const readFavorites = () => invoke<string[]>("read_favorites");
export const writeFavorites = (favorites: string[]) =>
  invoke<void>("write_favorites", { favorites });

// 앱 설정. 노트 루트의 .settings.json 한 파일. 필드를 더하면 Rust settings.rs도 같이 고친다.
export type Settings = {
  theme: "dark" | "light";
  memoTheme: "auto" | "dark" | "light"; // 메모 편집기만의 테마. auto면 theme을 따른다
  pinned: boolean; // Orbit 창 항상 위
  fontSize: number; // 메모 본문 글자 크기
  memoSideWidth: number; // 메모 화면의 목록 너비
  orbVisible: boolean;
  orbOpacity: number; // 오브(펫)의 불투명도 0.1~1.0 (설정 화면의 투명도 90~0%)
  orbX: number | null; // 오브 창의 x (물리 픽셀), 끌어 놓은 뒤에만 저장. null이면 화면 오른쪽 아래. y는 늘 바닥
  petKind: PetKind;
  petSize: PetSize;
  petWander: PetWander;
  clipboardEnabled: boolean; // 클립보드 기록
  shortcutQuickMemo: string; // 전역 단축키 (예: "ctrl+alt+m"). 비우면 없음
  shortcutLauncher: string;
  shortcutAssistant: string; // 오르빗 채팅 패널 열기·닫기
  panelPinned: boolean; // 오르빗 채팅 패널 고정 (다른 곳을 클릭해도 안 닫힘)
  googleHiddenTitles: string[]; // 제목에 이 단어가 들어간 구글 일정은 Orbit에서 숨김
  usageEnabled: boolean; // 앱 사용 시간 기록
  shortcutCapture: string; // 영역 캡처 전역 단축키. 비우면 없음
  shortcutColorPick: string; // 색상 추출 전역 단축키. 비우면 없음
  meetingModeEnabled: boolean; // 진행 중인 일정 동안 알림을 미루고 오브에 회의 표시
  backupDir: string | null; // 전체 백업(.zip) 폴더. null이면 문서\Orbit 백업
  lastBackupAt: string | null; // 마지막 백업 시각 (RFC 3339). null이면 아직 없음
};
// null이면 아직 설정 파일이 없다 (첫 실행)
export const readSettings = () => invoke<Settings | null>("read_settings");
// 전체 덮어쓰기 — 첫 실행 이관 전용. 평소 변경은 updateSettings(바뀐 필드만)로.
export const writeSettings = (settings: Settings) =>
  invoke<void>("write_settings", { settings });
export const updateSettings = (patch: Partial<Settings>) =>
  invoke<Settings>("update_settings", { patch });

// 메모 폴더 전체 백업(.zip). 설정 화면의 "데이터" 절.
export const backupDir = () => invoke<string>("backup_dir"); // 지금 쓰이는 백업 폴더
// 폴더 선택 대화상자. 고르면 Rust가 설정에 저장하고(settings-changed) 경로를, 취소하면 null을 돌려준다
export const pickBackupDir = () => invoke<string | null>("pick_backup_dir");
export const backupNotes = () => invoke<string>("backup_notes"); // 만든 .zip 경로
export const openBackupDir = () => invoke<void>("open_backup_dir");
