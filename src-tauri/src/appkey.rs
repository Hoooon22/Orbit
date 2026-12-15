//! 키보드의 계산기 키(VK_LAUNCH_APP2)를 전역 단축키로 쓴다.
//! 단축키 플러그인(global-hotkey)이 이 키를 몰라 RegisterHotKey로 직접 건다.
//! WM_HOTKEY는 등록한 스레드의 메시지 큐로 오므로, 전용 스레드가 등록하고 메시지를 돈다.

use tauri::AppHandle;

/// 설정 칸에 적힌 값이 계산기 키인지
pub fn is_calculator(s: &str) -> bool {
    matches!(s.trim().to_lowercase().as_str(), "calculator" | "calc" | "계산기")
}

#[cfg(windows)]
mod imp {
    use super::AppHandle;
    use std::sync::{mpsc, Mutex};
    use std::thread::JoinHandle;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_NOREPEAT, VK_LAUNCH_APP2,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_HOTKEY, WM_QUIT,
    };

    const ID: i32 = 1;
    static THREAD: Mutex<Option<(u32, JoinHandle<()>)>> = Mutex::new(None);

    /// 걸어 둔 계산기 키를 푼다. 스레드가 끝나야(등록 해제) 다시 걸 수 있으므로 기다린다
    pub fn clear() {
        let Some((id, handle)) = THREAD.lock().unwrap().take() else { return };
        if unsafe { PostThreadMessageW(id, WM_QUIT, WPARAM(0), LPARAM(0)) }.is_ok() {
            let _ = handle.join();
        }
    }

    /// 계산기 키를 누르면 action을 부른다. 다른 프로그램이 이미 쥐고 있으면 false
    pub fn register(app: AppHandle, action: fn(&AppHandle)) -> bool {
        clear();
        let (tx, rx) = mpsc::channel();
        let handle = std::thread::spawn(move || unsafe {
            let mut msg = MSG::default();
            let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE); // 이 스레드의 메시지 큐를 만든다
            let ok = RegisterHotKey(None, ID, MOD_NOREPEAT, VK_LAUNCH_APP2.0 as u32).is_ok();
            let _ = tx.send(ok.then(|| GetCurrentThreadId()));
            if !ok {
                return;
            }
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                if msg.message == WM_HOTKEY {
                    action(&app);
                }
            }
            let _ = UnregisterHotKey(None, ID);
        });
        match rx.recv() {
            Ok(Some(id)) => {
                *THREAD.lock().unwrap() = Some((id, handle));
                true
            }
            _ => false,
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::AppHandle;
    pub fn clear() {}
    pub fn register(_app: AppHandle, _action: fn(&AppHandle)) -> bool {
        false
    }
}

pub use imp::{clear, register};
