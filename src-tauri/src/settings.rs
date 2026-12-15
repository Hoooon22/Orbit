//! 앱 설정. 노트 루트의 `.settings.json` 한 파일에 둔다.
//! WebView localStorage는 앱 식별자가 바뀌면 사라지고 창마다 따로라, 창이 여럿이 되어도
//! 한 곳에서 읽고 쓰도록 파일로 뺐다. Rust가 직접 읽어야 하는 값(단축키·오브 위치 등)도
//! 나중에 여기에 붙는다.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::notes::NotesRoot;
use crate::store::save_atomic;

const FILE: &str = ".settings.json";

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: String, // "dark" | "light"
    pub memo_theme: String, // 메모 편집기만의 테마 "auto"(theme을 따름) | "dark" | "light"
    pub pinned: bool,  // Orbit 창 항상 위
    pub font_size: u32, // 메모 본문 글자 크기
    pub memo_side_width: u32, // 메모 화면의 목록 너비 (경계선 드래그로 조절)
    pub orb_visible: bool,
    pub orb_opacity: f64, // 오브(펫)의 불투명도 0.1~1.0 = 설정 화면의 투명도 90~0% (마우스를 올리면 잠시 또렷)
    /// 오브 창의 x (물리 픽셀). 끌어 놓거나 던진 뒤에만 저장한다. 없으면 주 모니터 오른쪽 아래.
    /// y는 저장하지 않는다 — 펫은 늘 그 모니터 작업 영역의 바닥에 선다.
    pub orb_x: Option<i32>,
    /// 펫 캐릭터 "pico" | "mofu" | "sprout" | "nova" | "mochi"
    pub pet_kind: String,
    /// 펫 크기 "small" | "medium" | "large" (창 크기는 orb::pet_box)
    pub pet_size: String,
    /// 돌아다니기 빈도 "off" | "low" | "normal" | "high"
    pub pet_wander: String,
    pub clipboard_enabled: bool, // 클립보드 기록 (끄면 감시는 계속하되 기록만 안 함)
    /// 전역 단축키 (tauri-plugin-global-shortcut 표기, 예: "ctrl+alt+m"). 비우면 등록하지 않는다.
    pub shortcut_quick_memo: String,
    pub shortcut_launcher: String,
    /// 오르빗 채팅 패널 열기·닫기 (열리면 입력창에 커서)
    pub shortcut_assistant: String,
    /// 오르빗 채팅 패널 고정: 켜면 다른 곳을 클릭해도 패널이 닫히지 않는다
    pub panel_pinned: bool,
    /// 구글 일정 중 제목에 이 단어가 들어가면 Orbit에서 숨긴다 (구글에는 그대로). 대소문자 무시.
    pub google_hidden_titles: Vec<String>,
    /// 앱 사용 시간 기록 (끄면 샘플링은 돌되 더하지 않는다)
    pub usage_enabled: bool,
    /// 영역 캡처·색상 추출 전역 단축키. 비우면 등록하지 않는다.
    pub shortcut_capture: String,
    pub shortcut_color_pick: String,
    /// 회의 모드: 진행 중인 일정(종일 제외) 동안 할 일 알림을 미루고 오브에 회의 표시
    pub meeting_mode_enabled: bool,
    /// 전체 백업(.zip)을 두는 폴더. None이면 `문서\Orbit 백업` (backup::default_dir)
    pub backup_dir: Option<String>,
    /// 마지막으로 백업한 시각 (RFC 3339). None이면 아직 한 번도 안 함
    pub last_backup_at: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "dark".into(),
            memo_theme: "auto".into(),
            pinned: false,
            font_size: 14,
            memo_side_width: 240,
            orb_visible: true,
            orb_opacity: 1.0,
            orb_x: None,
            pet_kind: "pico".into(),
            pet_size: "medium".into(),
            pet_wander: "normal".into(),
            clipboard_enabled: true,
            shortcut_quick_memo: "ctrl+alt+m".into(),
            shortcut_launcher: "alt+space".into(),
            shortcut_assistant: "ctrl+alt+o".into(),
            panel_pinned: false,
            google_hidden_titles: Vec::new(),
            usage_enabled: true,
            shortcut_capture: "ctrl+alt+c".into(),
            shortcut_color_pick: String::new(),
            meeting_mode_enabled: false,
            backup_dir: None,
            last_backup_at: None,
        }
    }
}

/// None이면 아직 설정 파일이 없는 것 (첫 실행). 프런트가 localStorage 값을 옮겨 오는 데 쓴다.
pub struct SettingsState(pub Mutex<Option<Settings>>);

pub fn load(root: &std::path::Path) -> Option<Settings> {
    let text = std::fs::read_to_string(root.join(FILE)).ok()?;
    // 파일이 깨졌으면 기본값으로 시작하되 "파일 있음"으로 취급해 옛 localStorage를 다시 끌어오지 않는다
    Some(serde_json::from_str(&text).unwrap_or_default())
}

#[tauri::command]
pub fn read_settings(state: State<SettingsState>) -> Result<Option<Settings>, String> {
    Ok(state.0.lock().map_err(|e| e.to_string())?.clone())
}

pub fn save(root: &std::path::Path, settings: &Settings) -> Result<(), String> {
    save_atomic(&root.join(FILE), settings)
}

/// 전체 덮어쓰기. 첫 실행에 옛 localStorage 값을 옮겨 올 때만 쓴다.
#[tauri::command]
pub fn write_settings(
    app: AppHandle,
    root: State<NotesRoot>,
    state: State<SettingsState>,
    settings: Settings,
) -> Result<(), String> {
    let mut cur = state.0.lock().map_err(|e| e.to_string())?;
    save(&root.0, &settings)?;
    *cur = Some(settings);
    let _ = app.emit("settings-changed", ());
    Ok(())
}

/// 바뀐 필드만 받아 현재 설정에 병합한다. 창(워크스페이스·오브)마다 자기 사본을 통째로 쓰면
/// 다른 창이 방금 바꾼 값(오브 위치 등)을 옛 값으로 되돌리므로, 변경은 반드시 이 경로로 한다.
#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    root: State<NotesRoot>,
    state: State<SettingsState>,
    patch: serde_json::Value,
) -> Result<Settings, String> {
    let serde_json::Value::Object(patch) = patch else {
        return Err("patch는 객체여야 합니다".into());
    };
    let touches_meeting = patch.contains_key("meetingModeEnabled");
    let mut cur = state.0.lock().map_err(|e| e.to_string())?;
    let mut merged = serde_json::to_value(cur.clone().unwrap_or_default()).map_err(|e| e.to_string())?;
    if let serde_json::Value::Object(map) = &mut merged {
        map.extend(patch);
    }
    let next: Settings = serde_json::from_value(merged).map_err(|e| e.to_string())?;
    save(&root.0, &next)?;
    *cur = Some(next.clone());
    drop(cur);
    let _ = app.emit("settings-changed", ());
    if touches_meeting {
        // 회의 모드는 다음 분 틱을 기다리지 않고 바로 반영 (설정 락을 놓은 뒤에 — refresh가 다시 잠근다)
        crate::meeting::refresh(&app);
        crate::meeting::sync_tray(&app);
    }
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_merges_only_given_fields() {
        let base = Settings { theme: "light".into(), orb_x: Some(10), ..Default::default() };
        let mut v = serde_json::to_value(&base).unwrap();
        let patch = serde_json::json!({"orbX": 99, "petSize": "large"}).as_object().cloned().unwrap();
        v.as_object_mut().unwrap().extend(patch);
        let next: Settings = serde_json::from_value(v).unwrap();
        assert_eq!(next.theme, "light"); // 건드리지 않은 필드 유지
        assert_eq!((next.orb_x, next.pet_size.as_str()), (Some(99), "large"));
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        // 옛 버전의 키(tabs·orbY 등)가 남아 있어도 무시하고 읽힌다
        let s: Settings = serde_json::from_str(r#"{"theme":"light","tabs":["a.md"],"orbY":700}"#).unwrap();
        assert_eq!(s.theme, "light");
        assert_eq!(s.font_size, 14);
        assert!(s.orb_visible);
        assert_eq!(s.pet_kind, "pico");
    }
}
