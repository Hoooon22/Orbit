//! 오르빗 비서. 펫을 누르면 뜨는 패널의 채팅 상대로, Claude Messages API를 직접 부른다.
//!
//! - 한 대화(세션)의 메시지는 API 형식 그대로 들고 있다가 매 요청에 통째로 보낸다. thinking·tool_use
//!   블록은 손대지 않고 되돌려 보내야 하므로 `Value`로만 다룬다.
//! - 도구는 여기서 실행한다: 할 일·일정·루틴 같은 목록(store.rs)과 메모(notes.rs)를 읽고 고친다.
//! - 세션이 끝나면("새 대화" 또는 30분 무응답) Claude에게 요약을 시켜 `비서/대화/`에 메모로 남기고,
//!   새 세션은 `비서/기억.md`와 최근 요약을 system에 넣고 시작한다.
//! - API 키·모델은 기기 종속이라 로컬 데이터 폴더에 둔다 (문서 폴더의 백업·동기화에 키가 섞이지 않게).
//!   Rust용 공식 SDK가 없어 raw HTTP(SSE)로 부른다.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use chrono::{Local, NaiveDateTime, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::notes::{self, NotesRoot};
use crate::store::{self, save_atomic, ListLock};

const CONFIG_FILE: &str = "assistant.json";
const SESSION_FILE: &str = "assistant-session.json";
const API_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2026-10-21";
const FALLBACK_BETA: &str = "server-side-fallback-2026-07-01";
const DEFAULT_MODEL: &str = "claude-opus-5-5";
/// 이만큼 말이 없으면 세션을 요약하고 끝낸다
const IDLE_END_MS: i64 = 30 * 60 * 1000;
/// 한 번의 질문에 도구를 연달아 쓰는 횟수 상한 (무한 루프 방지)
const MAX_TURNS: usize = 20;
/// 도구 결과가 이보다 길면 자르고, 잘랐다고 알린다
const RESULT_LIMIT: usize = 60_000;
const MEMORY_NOTE: &str = "비서/기억.md";
const SUMMARY_DIR: &str = "비서/대화";
const REMIND_FORMAT: &str = "%Y-%m-%d %H:%M";

const PERSONA: &str = "너는 '오르빗'이다. 사용자의 Windows 데스크톱 앱 Orbit 안에 사는 개인 비서이고, 화면 구석의 작은 채팅 패널(폭 440px)에서 사용자와 대화한다.

# 말하기
- 한국어로, 짧고 담백하게 답한다. 패널이 좁으니 표·제목·긴 목록은 피하고, 꾸밈은 **굵게**와 \"- \" 목록 정도만 쓴다.
- 도구로 무엇을 바꿨으면 무엇을 했는지 한 줄로 알린다. 하지 않은 일을 했다고 말하지 않는다.

# 할 수 있는 일
- 도구로 사용자의 할 일·일정·매일 루틴·타이머·작업 기록과 메모(마크다운 파일)를 읽고, 추가하고, 고치고, 지울 수 있다. 사용자가 맡긴 일은 되묻지 말고 바로 한다. 다만 여러 항목을 한꺼번에 지우거나 메모를 통째로 덮어쓰는 일은 대상이 분명할 때만 한다.
- 사용자의 데이터에 관한 질문에는 짐작하지 말고 도구로 읽어서 답한다.
- 사용자 메시지 앞의 <now>는 그 메시지를 보낸 현지 시각이다. \"내일\", \"이따 3시\" 같은 말은 이것을 기준으로 날짜·시각으로 바꾼다.

# 기억
- 대화가 끝나면 요약만 남고 원문은 사라진다. 아래 '기억'에 지난 대화 요약이 있으면 이어서 대화한다.
- 사용자에 대해 오래 기억해 둘 만한 것(선호, 진행 중인 일, 자주 쓰는 이름·용어, 다시 묻지 않아도 될 사실)을 알게 되면 메모 `비서/기억.md`에 append_note로 한 줄씩 적어 둔다. 낡은 내용은 read_note로 읽은 뒤 write_note로 고쳐 쓴다. 이 파일은 새 대화마다 네게 다시 주어진다.";

const SUMMARY_PROMPT: &str = "이 대화를 여기서 끝낸다. 나중의 네가 읽고 이어 갈 수 있게 요약해라. 도구는 쓰지 마라.
형식: 첫 줄은 대화 제목(20자 이내, 꾸밈 없이). 한 줄 띄고 \"- \" 불릿으로 결정·알게 된 사실, 네가 한 일, 남은 일을 적는다. 전체 10줄 이내. 요약만 출력한다.";

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
struct Config {
    api_key: String,
    model: String,
}

impl Config {
    /// 설정의 키, 없으면 환경 변수. 인증 방식을 바꿀 때는 여기와 `call`의 헤더만 고치면 된다.
    fn key(&self) -> Option<String> {
        let k = self.api_key.trim();
        if !k.is_empty() {
            return Some(k.to_string());
        }
        std::env::var("ANTHROPIC_API_KEY").ok().filter(|k| !k.trim().is_empty())
    }

    fn model(&self) -> &str {
        let m = self.model.trim();
        if m.is_empty() { DEFAULT_MODEL } else { m }
    }
}

/// 진행 중인 대화. 턴마다 파일에 남겨 앱을 껐다 켜도 이어진다.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
struct Session {
    messages: Vec<Value>,
    /// 세션을 시작할 때 읽은 기억. 세션 동안 고정해 프롬프트 캐시가 깨지지 않게 한다
    memory: String,
    last_at: i64,
}

pub struct AssistantState {
    config: Mutex<Config>,
    session: Mutex<Session>,
    error: Mutex<Option<String>>,
    busy: AtomicBool,
    cancel: AtomicBool,
    dir: PathBuf,
}

impl AssistantState {
    pub fn load(local: &Path) -> Self {
        let read = |name: &str| std::fs::read_to_string(local.join(name)).ok();
        Self {
            config: Mutex::new(read(CONFIG_FILE).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()),
            session: Mutex::new(read(SESSION_FILE).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()),
            error: Mutex::new(None),
            busy: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            dir: local.to_path_buf(),
        }
    }

    fn save<T: Serialize>(&self, name: &str, value: &T) {
        let _ = std::fs::create_dir_all(&self.dir);
        let _ = save_atomic(&self.dir.join(name), value);
    }

    fn save_session(&self) {
        if let Ok(s) = self.session.lock() {
            self.save(SESSION_FILE, &*s);
        }
    }

    fn set_error(&self, e: Option<String>) {
        if let Ok(mut cur) = self.error.lock() {
            *cur = e;
        }
    }
}

fn now_ms() -> i64 {
    Local::now().timestamp_millis()
}

fn idle_expired(last_at: i64, now: i64) -> bool {
    now - last_at >= IDLE_END_MS
}

// ── 요청 ───────────────────────────────────────

fn tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({
        "name": name,
        "description": description,
        // 긴 메모 본문도 만들어지는 대로 흘러오게. 대신 입력 검증은 우리가 한다 (Turn::apply, run_tool)
        "eager_input_streaming": true,
        "input_schema": { "type": "object", "properties": properties, "required": required },
    })
}

fn tools() -> Value {
    let list = json!({
        "type": "string",
        "enum": ["todos", "events", "routines", "timers", "worklog"],
        "description": "todos=할 일, events=일정(캘린더), routines=매일 루틴, timers=작업 타이머, worklog=작업 기록",
    });
    json!([
        tool(
            "list_items",
            "사용자의 목록 하나를 통째로 읽는다. 할 일·일정·루틴에 관해 답하거나 항목을 고치고 지우기 전에(id가 필요하다) 부른다.",
            json!({ "list": list }),
            &["list"],
        ),
        tool(
            "add_item",
            "목록에 항목을 추가한다. id는 자동으로 붙는다. 항목 필드 — \
             todos: text, done(기본 false), start·end(YYYY-MM-DD, 마감은 end가 있으면 end 없으면 start), time(HH:MM), \
             remindAt(알림 시각 \"YYYY-MM-DD HH:MM\", 사용자가 알려 달라고 했을 때만), kind(\"later\"면 당장 할 일이 아니라 '기억해야 할 일'), note. \
             events: title, date(YYYY-MM-DD), endDate, time(HH:MM, 없으면 종일), endTime, repeat(\"yearly\"=해마다), note. \
             routines: text, time(HH:MM, 그 시각에 알림), note. \
             worklog: title, hours(숫자), note. \
             timers는 형태를 list_items로 먼저 확인한다.",
            json!({ "list": list, "item": { "type": "object", "description": "추가할 항목" } }),
            &["list", "item"],
        ),
        tool(
            "patch_item",
            "항목의 일부 필드를 고친다. patch에 든 필드만 바뀌고, 값이 null이면 그 필드가 지워진다. \
             할 일 완료는 {\"done\": true}, 루틴을 오늘 한 것으로 표시하려면 {\"doneOn\": \"YYYY-MM-DD\"}(아침 9시 전이면 전날 날짜).",
            json!({ "list": list, "id": { "type": "string" }, "patch": { "type": "object" } }),
            &["list", "id", "patch"],
        ),
        tool(
            "remove_item",
            "항목을 목록에서 지운다. 되돌릴 수 없으니 사용자가 지우라고 한 항목만 지운다.",
            json!({ "list": list, "id": { "type": "string" } }),
            &["list", "id"],
        ),
        tool(
            "google_events",
            "연결된 구글 캘린더의 일정을 읽는다(읽기 전용). 일정을 물으면 list_items(events)와 함께 부른다.",
            json!({
                "from": { "type": "string", "description": "YYYY-MM-DD. 이 날짜 이후만" },
                "to": { "type": "string", "description": "YYYY-MM-DD. 이 날짜 이전만" },
            }),
            &[],
        ),
        tool(
            "list_notes",
            "메모 폴더의 모든 메모·폴더 경로를 본다. 어떤 메모가 있는지, 어디에 저장할지 알아볼 때 부른다.",
            json!({}),
            &[],
        ),
        tool(
            "search_notes",
            "메모의 제목과 본문에서 단어를 찾는다. 사용자가 예전에 적은 내용이나 지난 대화 요약(비서/대화)을 찾을 때 부른다.",
            json!({ "query": { "type": "string" } }),
            &["query"],
        ),
        tool(
            "read_note",
            "메모 하나의 본문(마크다운)을 읽는다.",
            json!({ "path": { "type": "string", "description": "메모 폴더 기준 경로, 예: 업무/회의.md" } }),
            &["path"],
        ),
        tool(
            "write_note",
            "메모를 만들거나 본문 전체를 바꿔 쓴다. 폴더가 없으면 만든다. 이미 있는 메모는 내용이 통째로 바뀌므로, \
             일부만 고칠 때는 read_note로 읽은 뒤 고친 전문을 넘긴다.",
            json!({
                "path": { "type": "string", "description": "메모 폴더 기준 경로, 예: 업무/회의.md" },
                "content": { "type": "string", "description": "마크다운 본문 전체" },
            }),
            &["path", "content"],
        ),
        tool(
            "append_note",
            "메모 끝에 내용을 덧붙인다. 메모가 없으면 만든다. \"이거 적어 둬\" 같은 부탁과 비서/기억.md 갱신에 쓴다.",
            json!({ "path": { "type": "string" }, "content": { "type": "string" } }),
            &["path", "content"],
        ),
        tool(
            "rename_note",
            "메모나 폴더의 이름을 바꾼다(같은 폴더 안에서).",
            json!({ "path": { "type": "string" }, "newName": { "type": "string", "description": "새 이름 (경로 아님)" } }),
            &["path", "newName"],
        ),
        tool(
            "move_note",
            "메모나 폴더를 다른 폴더로 옮긴다.",
            json!({ "path": { "type": "string" }, "dir": { "type": "string", "description": "옮겨 갈 폴더 경로. 맨 위는 빈 문자열" } }),
            &["path", "dir"],
        ),
        tool(
            "delete_note",
            "메모나 폴더를 Windows 휴지통으로 보낸다(복구 가능). 사용자가 지우라고 한 것만 지운다.",
            json!({ "path": { "type": "string" } }),
            &["path"],
        ),
        tool(
            "open_orbit",
            "큰 Orbit 창을 띄워 화면을 보여 준다. 사용자가 열어 달라고 했을 때만 부른다.",
            json!({ "view": {
                "type": "string",
                "description": "home | memo@메모경로 | todo | timer | calendar@YYYY-MM-DD | clipboard | launcher | settings",
            } }),
            &["view"],
        ),
    ])
}

fn system_text(memory: &str) -> String {
    if memory.trim().is_empty() {
        PERSONA.to_string()
    } else {
        format!("{PERSONA}\n\n# 기억 (이 대화를 시작할 때 읽은 것)\n{memory}")
    }
}

fn request_body(model: &str, memory: &str, messages: &[Value], summarize: bool) -> Value {
    let mut body = json!({
        "model": model,
        "max_tokens": 64000,
        "stream": true,
        "output_config": { "effort": "medium" },
        // 마지막 블록에 캐시 지점을 자동으로 둔다. system·tools·앞선 대화가 턴마다 캐시에서 읽힌다
        "cache_control": { "type": "ephemeral" },
        "system": system_text(memory),
        "tools": tools(),
        "messages": messages,
    });
    // 안전 분류기가 거절하면 서버가 다른 모델로 다시 돌린다. Haiku에는 이 기능이 없다
    if !model.contains("haiku") {
        body["fallbacks"] = json!("default");
    }
    if summarize {
        body["tool_choice"] = json!({ "type": "none" });
    }
    body
}

fn http_error(status: u16, body: &str) -> String {
    let detail = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v["error"]["message"].as_str().map(str::to_string))
        .unwrap_or_default();
    match status {
        401 | 403 => "API 키가 올바르지 않거나 권한이 없습니다. 설정에서 확인해 주세요.".into(),
        429 => "요청이 너무 잦거나 한도를 넘었습니다. 잠시 뒤 다시 해 주세요.".into(),
        500..=599 => "Claude 서버가 지금 응답하지 못합니다. 잠시 뒤 다시 해 주세요.".into(),
        _ => format!("요청이 거부됐습니다 ({status}): {detail}"),
    }
}

/// 스트림 이벤트를 모아 한 번의 응답(content 블록 목록)으로 되돌린다
#[derive(Default)]
struct Turn {
    blocks: Vec<Value>,
    /// tool_use 블록의 입력 JSON 조각 (블록 번호별)
    partial: Vec<String>,
    stop_reason: String,
    /// 입력 JSON이 깨진 tool_use: (id, 받은 원문)
    bad: Vec<(String, String)>,
}

fn append(block: &mut Value, key: &str, more: &str) {
    let cur = block.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    block[key] = Value::String(cur + more);
}

impl Turn {
    /// 이벤트 하나를 반영한다. 화면에 흘려보낼 글자가 있으면 돌려준다.
    fn apply(&mut self, ev: &Value) -> Result<Option<String>, String> {
        let idx = ev["index"].as_u64().unwrap_or(0) as usize;
        match ev["type"].as_str().unwrap_or("") {
            "content_block_start" => {
                while self.blocks.len() <= idx {
                    self.blocks.push(Value::Null);
                    self.partial.push(String::new());
                }
                self.blocks[idx] = ev["content_block"].clone();
            }
            "content_block_delta" => {
                let Some(block) = self.blocks.get_mut(idx) else { return Ok(None) };
                let d = &ev["delta"];
                match d["type"].as_str().unwrap_or("") {
                    "text_delta" => {
                        let t = d["text"].as_str().unwrap_or("");
                        append(block, "text", t);
                        return Ok(Some(t.to_string()));
                    }
                    "thinking_delta" => append(block, "thinking", d["thinking"].as_str().unwrap_or("")),
                    "signature_delta" => block["signature"] = d["signature"].clone(),
                    "input_json_delta" => self.partial[idx].push_str(d["partial_json"].as_str().unwrap_or("")),
                    _ => {}
                }
            }
            "content_block_stop" => {
                let Some(block) = self.blocks.get_mut(idx) else { return Ok(None) };
                if block["type"] == "tool_use" {
                    let raw = &self.partial[idx];
                    let parsed = if raw.trim().is_empty() { Ok(json!({})) } else { serde_json::from_str::<Value>(raw) };
                    match parsed {
                        Ok(v) if v.is_object() => block["input"] = v,
                        _ => {
                            block["input"] = json!({});
                            self.bad.push((block["id"].as_str().unwrap_or("").to_string(), raw.clone()));
                        }
                    }
                }
            }
            "message_delta" => {
                if let Some(s) = ev["delta"]["stop_reason"].as_str() {
                    self.stop_reason = s.to_string();
                }
            }
            "error" => {
                return Err(format!(
                    "Claude가 오류를 보냈습니다: {}",
                    ev["error"]["message"].as_str().unwrap_or("알 수 없는 오류")
                ));
            }
            _ => {}
        }
        Ok(None)
    }

    fn text(&self) -> String {
        self.blocks
            .iter()
            .filter(|b| b["type"] == "text")
            .filter_map(|b| b["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n\n")
    }
}

/// 요청 하나를 보내고 스트림을 끝까지 읽는다. 중지되면 None.
/// `app`이 있으면 글자가 오는 대로 "assistant-delta"로 방송한다.
fn call(app: Option<&AppHandle>, cfg: &Config, body: &Value, cancel: &AtomicBool) -> Result<Option<Turn>, String> {
    let key = cfg.key().ok_or("설정에서 API 키를 먼저 넣어 주세요.")?;
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(None) // 스트림은 길게 이어진다
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client
        .post(API_URL)
        .header("x-api-key", key)
        .header("anthropic-version", API_VERSION)
        .json(body);
    if body.get("fallbacks").is_some() {
        req = req.header("anthropic-beta", FALLBACK_BETA);
    }
    let resp = req.send().map_err(|e| format!("Claude에 연결하지 못했습니다: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(http_error(status.as_u16(), &resp.text().unwrap_or_default()));
    }
    let mut turn = Turn::default();
    for line in BufReader::new(resp).lines() {
        if cancel.load(Ordering::Relaxed) {
            return Ok(None);
        }
        let line = line.map_err(|e| format!("응답이 중간에 끊겼습니다: {e}"))?;
        let Some(data) = line.strip_prefix("data:") else { continue };
        let Ok(ev) = serde_json::from_str::<Value>(data.trim()) else { continue };
        if let (Some(text), Some(app)) = (turn.apply(&ev)?, app) {
            let _ = app.emit("assistant-delta", text);
        }
    }
    if turn.stop_reason.is_empty() {
        return Err("응답이 중간에 끊겼습니다.".into());
    }
    turn.blocks.retain(|b| !b.is_null());
    Ok(Some(turn))
}

// ── 도구 ───────────────────────────────────────

fn new_id() -> String {
    format!("{:032x}", rand::random::<u128>())
}

/// 모델이 읽기 쉽게 알림 시각(epoch ms)을 현지 시각 문자열로
fn remind_out(item: &mut Value) {
    let Some(ms) = item.get("remindAt").and_then(Value::as_i64) else { return };
    if let Some(t) = Local.timestamp_millis_opt(ms).single() {
        item["remindAt"] = Value::String(t.format(REMIND_FORMAT).to_string());
    }
}

/// 모델이 준 현지 시각 문자열을 저장 형식(epoch ms)으로
fn remind_in(item: &mut Map<String, Value>) -> Result<(), String> {
    let Some(Value::String(s)) = item.get("remindAt") else { return Ok(()) };
    let ms = NaiveDateTime::parse_from_str(s.trim(), REMIND_FORMAT)
        .ok()
        .and_then(|n| Local.from_local_datetime(&n).single())
        .map(|t| t.timestamp_millis())
        .ok_or_else(|| format!("remindAt은 \"YYYY-MM-DD HH:MM\" 형식이어야 합니다: {s}"))?;
    item.insert("remindAt".into(), json!(ms));
    Ok(())
}

/// 메모를 만들거나 덮어쓴다(append면 끝에 덧붙인다). 점으로 시작하는 이름(.todos.json·.settings.json 등
/// 앱 데이터 파일)은 메모가 아니므로 거부한다.
fn write_note_file(root: &Path, rel: &str, content: &str, append: bool) -> Result<String, String> {
    let rel = rel.trim().replace('\\', "/");
    let rel = if rel.to_lowercase().ends_with(".md") { rel } else { format!("{rel}.md") };
    if rel.split('/').any(|c| c.starts_with('.') || c.trim().is_empty()) {
        return Err(format!("메모 경로로 쓸 수 없습니다: {rel}"));
    }
    let path = notes::resolve(root, &rel)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let old = if append { std::fs::read_to_string(&path).unwrap_or_default() } else { String::new() };
    let text = if old.trim().is_empty() {
        content.to_string()
    } else {
        format!("{}\n\n{}", old.trim_end(), content)
    };
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(format!("{} ({rel})", if append { "덧붙였습니다" } else { "저장했습니다" }))
}

/// 메모 트리를 경로 목록으로 편다 (폴더는 끝에 "/")
fn flatten_tree(nodes: &Value, out: &mut Vec<String>) {
    for n in nodes.as_array().into_iter().flatten() {
        let path = n["path"].as_str().unwrap_or("");
        if n["isDir"].as_bool().unwrap_or(false) {
            out.push(format!("{path}/"));
            flatten_tree(&n["children"], out);
        } else {
            out.push(path.to_string());
        }
    }
}

fn to_json(v: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(v).map_err(|e| e.to_string())
}

fn run_tool(app: &AppHandle, name: &str, input: &Value) -> Result<String, String> {
    let arg = |k: &str| {
        input
            .get(k)
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| format!("{k} 값(문자열)이 필요합니다"))
    };
    let object = |k: &str| match input.get(k) {
        Some(Value::Object(m)) => Ok(m.clone()),
        _ => Err(format!("{k}은(는) 객체여야 합니다")),
    };
    let root = || app.state::<NotesRoot>();
    let lock = || app.state::<ListLock>();
    match name {
        "list_items" => {
            let mut items = store::list_items(root(), arg("list")?)?;
            items.iter_mut().for_each(remind_out);
            to_json(&items)
        }
        "add_item" => {
            let list = arg("list")?;
            let mut item = object("item")?;
            let id = new_id();
            item.insert("id".into(), json!(id));
            if list == "todos" {
                item.entry("done").or_insert(json!(false));
            }
            remind_in(&mut item)?;
            store::list_add(app.clone(), root(), lock(), list, Value::Object(item))?;
            Ok(format!("추가했습니다 (id: {id})"))
        }
        "patch_item" => {
            let mut patch = object("patch")?;
            remind_in(&mut patch)?;
            store::list_patch(app.clone(), root(), lock(), arg("list")?, arg("id")?, Value::Object(patch))?;
            Ok("고쳤습니다".into())
        }
        "remove_item" => {
            store::list_remove(app.clone(), root(), lock(), arg("list")?, arg("id")?)?;
            Ok("지웠습니다".into())
        }
        "google_events" => {
            let (from, to) = (arg("from").ok(), arg("to").ok());
            let events: Vec<_> = app
                .state::<crate::google::GoogleState>()
                .events_snapshot()
                .into_iter()
                .filter(|e| {
                    let last = e.end_date.as_deref().unwrap_or(&e.date);
                    from.as_deref().map(|f| last >= f).unwrap_or(true)
                        && to.as_deref().map(|t| e.date.as_str() <= t).unwrap_or(true)
                })
                .collect();
            to_json(&events)
        }
        "list_notes" => {
            let tree = serde_json::to_value(notes::list_tree(root())?).map_err(|e| e.to_string())?;
            let mut paths = Vec::new();
            flatten_tree(&tree, &mut paths);
            Ok(if paths.is_empty() { "메모가 없습니다".into() } else { paths.join("\n") })
        }
        "search_notes" => to_json(&notes::search_notes(root(), arg("query")?)?),
        "read_note" => notes::read_note(root(), arg("path")?),
        "write_note" => write_note_file(&root().0, &arg("path")?, &arg("content")?, false),
        "append_note" => write_note_file(&root().0, &arg("path")?, &arg("content")?, true),
        "rename_note" => notes::rename_entry(root(), arg("path")?, arg("newName")?).map(|p| format!("이름을 바꿨습니다: {p}")),
        "move_note" => notes::move_entry(root(), arg("path")?, arg("dir")?).map(|p| format!("옮겼습니다: {p}")),
        "delete_note" => notes::delete_entry(root(), arg("path")?).map(|_| "휴지통으로 보냈습니다".into()),
        "open_orbit" => {
            crate::orb::show_dashboard(app.clone(), Some(arg("view")?));
            Ok("열었습니다".into())
        }
        _ => Err(format!("알 수 없는 도구입니다: {name}")),
    }
}

/// 긴 결과는 자르되, 잘랐다는 사실을 모델에게 알린다
fn clip(text: String) -> String {
    let total = text.chars().count();
    if total <= RESULT_LIMIT {
        return text;
    }
    let head: String = text.chars().take(RESULT_LIMIT).collect();
    format!("{head}\n\n(결과가 길어 잘렸습니다: 전체 {total}자 중 앞 {RESULT_LIMIT}자)")
}

/// 채팅에 보여 줄 도구 한 줄 ("무엇을 건드렸는지")
fn tool_label(name: &str, input: &Value) -> String {
    let s = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
    let list = match s("list") {
        "todos" => "할 일",
        "events" => "일정",
        "routines" => "루틴",
        "timers" => "타이머",
        "worklog" => "작업 기록",
        other => other,
    };
    let item = &input["item"];
    let title = item["text"].as_str().or(item["title"].as_str()).or(item["name"].as_str()).unwrap_or("");
    match name {
        "list_items" => format!("{list} 읽기"),
        "add_item" => format!("{list} 추가: {title}"),
        "patch_item" => format!("{list} 수정"),
        "remove_item" => format!("{list} 삭제"),
        "google_events" => "구글 일정 읽기".into(),
        "list_notes" => "메모 목록 보기".into(),
        "search_notes" => format!("메모 검색: {}", s("query")),
        "read_note" => format!("메모 읽기: {}", s("path")),
        "write_note" => format!("메모 저장: {}", s("path")),
        "append_note" => format!("메모에 덧붙임: {}", s("path")),
        "rename_note" => format!("이름 변경: {} → {}", s("path"), s("newName")),
        "move_note" => format!("메모 이동: {}", s("path")),
        "delete_note" => format!("메모 삭제: {}", s("path")),
        "open_orbit" => "Orbit 창 열기".into(),
        other => other.to_string(),
    }
}

// ── 대화 루프 ───────────────────────────────────

fn push(app: &AppHandle, st: &AssistantState, msg: Value) {
    if let Ok(mut s) = st.session.lock() {
        s.messages.push(msg);
        s.last_at = now_ms();
    }
    st.save_session();
    let _ = app.emit("assistant-changed", ());
}

/// 사용자 메시지가 붙은 뒤: 답이 끝날 때까지 요청 → 도구 실행 → 재요청을 되풀이한다
fn run(app: &AppHandle) -> Result<(), String> {
    let st = app.state::<AssistantState>();
    let cfg = st.config.lock().map_err(|e| e.to_string())?.clone();
    for _ in 0..MAX_TURNS {
        let body = {
            let s = st.session.lock().map_err(|e| e.to_string())?;
            request_body(cfg.model(), &s.memory, &s.messages, false)
        };
        let Some(turn) = call(Some(app), &cfg, &body, &st.cancel)? else { return Ok(()) };
        // 거절·잘린 응답은 tool_use가 도중에 끊겼을 수 있으니 기록하지도, 도구를 돌리지도 않는다
        match turn.stop_reason.as_str() {
            "refusal" => return Err("오르빗이 이 요청에는 답하지 않겠다고 했습니다.".into()),
            "max_tokens" => return Err("답이 너무 길어 중간에 끊겼습니다. 나눠서 다시 물어봐 주세요.".into()),
            _ => {}
        }
        if turn.blocks.is_empty() {
            return Ok(());
        }
        let calls: Vec<(String, String, Value)> = turn
            .blocks
            .iter()
            .filter(|b| b["type"] == "tool_use")
            .map(|b| {
                (
                    b["id"].as_str().unwrap_or("").to_string(),
                    b["name"].as_str().unwrap_or("").to_string(),
                    b["input"].clone(),
                )
            })
            .collect();
        push(app, &st, json!({ "role": "assistant", "content": turn.blocks }));
        if turn.stop_reason != "tool_use" || calls.is_empty() {
            return Ok(());
        }
        // tool_use를 기록했으면 결과도 반드시 한 메시지에 모두 붙인다 (빠지면 다음 요청이 거부된다)
        let results: Vec<Value> = calls
            .iter()
            .map(|(id, name, input)| {
                let outcome = match turn.bad.iter().find(|(bad_id, _)| bad_id == id) {
                    Some((_, raw)) => Err(json!({ "INVALID_JSON": raw }).to_string()),
                    None => run_tool(app, name, input),
                };
                match outcome {
                    Ok(text) => json!({ "type": "tool_result", "tool_use_id": id, "content": clip(text) }),
                    Err(e) => json!({ "type": "tool_result", "tool_use_id": id, "is_error": true, "content": e }),
                }
            })
            .collect();
        push(app, &st, json!({ "role": "user", "content": results }));
        if st.cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
    }
    Err("도구를 너무 많이 연달아 써서 멈췄습니다.".into())
}

// ── 요약·기억 ───────────────────────────────────

/// 새 세션이 읽을 기억: 기억 메모 전체 + 최근 대화 요약 5개
fn load_memory(root: &Path) -> String {
    let mut out = String::new();
    if let Ok(text) = std::fs::read_to_string(root.join(MEMORY_NOTE)) {
        if !text.trim().is_empty() {
            out.push_str(&format!("## {MEMORY_NOTE}\n{}\n", text.trim()));
        }
    }
    // 파일 이름이 날짜·시각으로 시작하므로 이름순 = 시간순
    let mut files: Vec<PathBuf> = std::fs::read_dir(root.join(SUMMARY_DIR))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x == "md").unwrap_or(false))
        .collect();
    files.sort();
    let recent = &files[files.len().saturating_sub(5)..];
    if !recent.is_empty() {
        out.push_str("\n## 최근 대화 요약 (오래된 것부터)\n");
    }
    for p in recent {
        let Ok(text) = std::fs::read_to_string(p) else { continue };
        let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let body: String = text.trim().chars().take(1500).collect();
        out.push_str(&format!("### {stem}\n{body}\n"));
    }
    out
}

/// 요약 파일 이름: "2026-12-15 1432 제목.md". 제목에서 파일 이름에 못 쓰는 글자를 빼고 40자로 자른다
fn summary_name(stamp: &str, title: &str) -> String {
    let clean: String = title
        .trim()
        .trim_start_matches('#')
        .trim()
        .chars()
        .filter(|c| !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') && !c.is_control())
        .take(40)
        .collect();
    let clean = clean.trim().trim_end_matches('.');
    if clean.is_empty() {
        format!("{stamp} 대화.md")
    } else {
        format!("{stamp} {clean}.md")
    }
}

fn save_summary(root: &Path, text: &str) -> Result<(), String> {
    let title = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let stamp = Local::now().format("%Y-%m-%d %H%M").to_string();
    let dir = root.join(SUMMARY_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(summary_name(&stamp, title)), text.trim()).map_err(|e| e.to_string())
}

/// 세션을 요약해 메모로 남기고 비운다. 요약 요청이 실패하면 세션을 그대로 둔다(다음에 다시 시도).
/// 오르빗의 답이 한 번도 없던 세션(키 오류 등)은 남길 것이 없으니 그냥 비운다.
fn end_session(app: &AppHandle) -> Result<(), String> {
    let st = app.state::<AssistantState>();
    let session = st.session.lock().map_err(|e| e.to_string())?.clone();
    if session.messages.iter().any(|m| m["role"] == "assistant") {
        let cfg = st.config.lock().map_err(|e| e.to_string())?.clone();
        let mut messages = session.messages.clone();
        messages.push(json!({ "role": "user", "content": SUMMARY_PROMPT }));
        let body = request_body(cfg.model(), &session.memory, &messages, true);
        let turn = call(None, &cfg, &body, &AtomicBool::new(false))?.ok_or("요약이 중지됐습니다")?;
        let text = turn.text();
        if !text.trim().is_empty() {
            save_summary(&app.state::<NotesRoot>().0, &text)?;
        }
    }
    if let Ok(mut s) = st.session.lock() {
        *s = Session::default();
    }
    st.save_session();
    Ok(())
}

/// 30분 넘게 말이 없는 세션을 요약하고 끝낸다 (앱을 껐다 켠 뒤 남아 있던 세션도 여기서 정리된다)
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(60));
        let st = app.state::<AssistantState>();
        let due = st
            .session
            .lock()
            .map(|s| !s.messages.is_empty() && idle_expired(s.last_at, now_ms()))
            .unwrap_or(false);
        if due && !st.busy.swap(true, Ordering::SeqCst) {
            if let Err(e) = end_session(&app) {
                eprintln!("오르빗 세션 요약 실패: {e}");
            }
            st.busy.store(false, Ordering::SeqCst);
            let _ = app.emit("assistant-changed", ());
        }
    });
}

// ── 화면 ───────────────────────────────────────

#[derive(Serialize, Debug, PartialEq)]
pub struct ViewMsg {
    role: String,
    text: String,
    /// 이 답을 하면서 쓴 도구 (한 줄씩)
    tools: Vec<String>,
}

#[derive(Serialize)]
pub struct View {
    messages: Vec<ViewMsg>,
    busy: bool,
    /// API 키가 있는지 (설정 또는 환경 변수)
    configured: bool,
    model: String,
    error: Option<String>,
}

/// API 형식의 대화를 화면용으로 줄인다: 사용자 글, 오르빗 글과 도구 한 줄. 도구 결과·thinking은 뺀다.
/// 도구를 쓰느라 여러 번에 나뉜 오르빗의 응답은 한 말풍선으로 합친다.
fn view_messages(messages: &[Value]) -> Vec<ViewMsg> {
    let mut out: Vec<ViewMsg> = Vec::new();
    for m in messages {
        let blocks = m["content"].as_array().cloned().unwrap_or_default();
        let texts: Vec<&str> = blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect();
        if m["role"] == "user" {
            // 첫 블록은 <now> 시각 표시, 마지막이 사용자가 쓴 글. 도구 결과만 든 메시지는 건너뛴다
            if let Some(text) = texts.last() {
                out.push(ViewMsg { role: "user".into(), text: text.to_string(), tools: vec![] });
            }
            continue;
        }
        let text = texts.join("\n\n");
        let tools: Vec<String> = blocks
            .iter()
            .filter(|b| b["type"] == "tool_use")
            .map(|b| tool_label(b["name"].as_str().unwrap_or(""), &b["input"]))
            .collect();
        match out.last_mut() {
            Some(last) if last.role == "assistant" => {
                if !text.is_empty() {
                    if !last.text.is_empty() {
                        last.text.push_str("\n\n");
                    }
                    last.text.push_str(&text);
                }
                last.tools.extend(tools);
            }
            _ => out.push(ViewMsg { role: "assistant".into(), text, tools }),
        }
    }
    out
}

#[tauri::command]
pub fn assistant_state(state: State<AssistantState>) -> Result<View, String> {
    let cfg = state.config.lock().map_err(|e| e.to_string())?;
    let session = state.session.lock().map_err(|e| e.to_string())?;
    Ok(View {
        messages: view_messages(&session.messages),
        busy: state.busy.load(Ordering::SeqCst),
        configured: cfg.key().is_some(),
        model: cfg.model().to_string(),
        error: state.error.lock().map_err(|e| e.to_string())?.clone(),
    })
}

/// 일을 다른 스레드에서 돌린다 (네트워크를 기다리는 동안 창이 멈추지 않게). 한 번에 하나만.
fn start(app: AppHandle, state: &AssistantState, work: fn(&AppHandle) -> Result<(), String>) -> Result<(), String> {
    if state.busy.swap(true, Ordering::SeqCst) {
        return Err("오르빗이 아직 일하는 중입니다.".into());
    }
    state.cancel.store(false, Ordering::Relaxed);
    state.set_error(None);
    std::thread::spawn(move || {
        let result = work(&app);
        let st = app.state::<AssistantState>();
        if let Err(e) = result {
            st.set_error(Some(e));
        }
        st.busy.store(false, Ordering::SeqCst);
        let _ = app.emit("assistant-changed", ());
    });
    Ok(())
}

#[tauri::command]
pub fn assistant_send(
    app: AppHandle,
    root: State<NotesRoot>,
    state: State<AssistantState>,
    text: String,
) -> Result<(), String> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Ok(());
    }
    if state.config.lock().map_err(|e| e.to_string())?.key().is_none() {
        return Err("설정에서 API 키를 먼저 넣어 주세요.".into());
    }
    // 세션을 잠근 채로 run을 띄운다 — run은 이 잠금이 풀린 뒤에야 세션을 읽으므로 새 메시지를 반드시 본다
    let mut session = state.session.lock().map_err(|e| e.to_string())?;
    start(app.clone(), &state, run)?;
    if session.messages.is_empty() {
        session.memory = load_memory(&root.0);
    }
    // 시각은 system이 아니라 메시지에 둔다 — system이 턴마다 바뀌면 캐시가 깨진다
    session.messages.push(json!({ "role": "user", "content": [
        { "type": "text", "text": format!("<now>{}</now>", Local::now().format("%Y-%m-%d %H:%M %A")) },
        { "type": "text", "text": text },
    ] }));
    session.last_at = now_ms();
    drop(session);
    state.save_session();
    let _ = app.emit("assistant-changed", ());
    Ok(())
}

/// 답하는 중이면 멈춘다 (받던 글은 버린다)
#[tauri::command]
pub fn assistant_stop(state: State<AssistantState>) {
    state.cancel.store(true, Ordering::Relaxed);
}

/// "새 대화": 지금 대화를 요약해 남기고 비운다
#[tauri::command]
pub fn assistant_new(app: AppHandle, state: State<AssistantState>) -> Result<(), String> {
    start(app, &state, end_session)
}

/// "/clear": 지금 대화를 요약 없이 버린다
#[tauri::command]
pub fn assistant_clear(app: AppHandle, state: State<AssistantState>) -> Result<(), String> {
    if state.busy.load(Ordering::SeqCst) {
        return Err("오르빗이 아직 일하는 중입니다.".into());
    }
    *state.session.lock().map_err(|e| e.to_string())? = Session::default();
    state.save_session();
    state.set_error(None);
    let _ = app.emit("assistant-changed", ());
    Ok(())
}

/// API 키·모델 저장. 넘기지 않은 값은 그대로 둔다. 빈 문자열이면 지운다(모델은 기본값으로).
#[tauri::command]
pub fn assistant_set_config(
    app: AppHandle,
    state: State<AssistantState>,
    api_key: Option<String>,
    model: Option<String>,
) -> Result<(), String> {
    let mut cfg = state.config.lock().map_err(|e| e.to_string())?;
    if let Some(k) = api_key {
        cfg.api_key = k.trim().to_string();
    }
    if let Some(m) = model {
        cfg.model = m.trim().to_string();
    }
    state.save(CONFIG_FILE, &*cfg);
    drop(cfg);
    let _ = app.emit("assistant-changed", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(turn: &mut Turn, events: &[Value]) -> String {
        let mut shown = String::new();
        for e in events {
            if let Some(t) = turn.apply(e).unwrap() {
                shown.push_str(&t);
            }
        }
        shown
    }

    #[test]
    fn turn_rebuilds_blocks_from_stream() {
        let mut turn = Turn::default();
        let shown = feed(
            &mut turn,
            &[
                json!({"type": "content_block_start", "index": 0, "content_block": {"type": "thinking", "thinking": "", "signature": ""}}),
                json!({"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": "sig"}}),
                json!({"type": "content_block_stop", "index": 0}),
                json!({"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": ""}}),
                json!({"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "넣을"}}),
                json!({"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "게요"}}),
                json!({"type": "content_block_stop", "index": 1}),
                json!({"type": "content_block_start", "index": 2, "content_block": {"type": "tool_use", "id": "t1", "name": "add_item", "input": {}}}),
                json!({"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": "{\"list\":\"to"}}),
                json!({"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": "dos\"}"}}),
                json!({"type": "content_block_stop", "index": 2}),
                json!({"type": "message_delta", "delta": {"stop_reason": "tool_use"}}),
            ],
        );
        assert_eq!(shown, "넣을게요"); // 화면에는 글만 흘러간다
        assert_eq!(turn.stop_reason, "tool_use");
        assert_eq!(turn.blocks[0]["signature"], "sig"); // thinking 블록은 그대로 되돌려 보낼 수 있게
        assert_eq!(turn.blocks[1]["text"], "넣을게요");
        assert_eq!(turn.blocks[2]["input"], json!({"list": "todos"}));
        assert!(turn.bad.is_empty());
    }

    #[test]
    fn turn_flags_broken_tool_input_and_stream_errors() {
        let mut turn = Turn::default();
        feed(
            &mut turn,
            &[
                json!({"type": "content_block_start", "index": 0, "content_block": {"type": "tool_use", "id": "t1", "name": "x", "input": {}}}),
                json!({"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta", "partial_json": "{\"a\": "}}),
                json!({"type": "content_block_stop", "index": 0}),
            ],
        );
        assert_eq!(turn.bad, [("t1".to_string(), "{\"a\": ".to_string())]);
        assert_eq!(turn.blocks[0]["input"], json!({})); // 깨진 입력으로 도구를 돌리지 않는다
        let err = turn.apply(&json!({"type": "error", "error": {"message": "overloaded"}}));
        assert!(err.unwrap_err().contains("overloaded"));
    }

    #[test]
    fn view_hides_tool_results_and_merges_assistant_turns() {
        let messages = [
            json!({"role": "user", "content": [{"type": "text", "text": "<now>…</now>"}, {"type": "text", "text": "회의 넣어 줘"}]}),
            json!({"role": "assistant", "content": [
                {"type": "thinking", "thinking": "", "signature": "s"},
                {"type": "tool_use", "id": "t1", "name": "add_item", "input": {"list": "todos", "item": {"text": "회의"}}},
            ]}),
            json!({"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}),
            json!({"role": "assistant", "content": [{"type": "text", "text": "넣었어요."}]}),
        ];
        assert_eq!(
            view_messages(&messages),
            [
                ViewMsg { role: "user".into(), text: "회의 넣어 줘".into(), tools: vec![] },
                ViewMsg { role: "assistant".into(), text: "넣었어요.".into(), tools: vec!["할 일 추가: 회의".into()] },
            ]
        );
    }

    #[test]
    fn summary_name_is_a_safe_file_name() {
        assert_eq!(summary_name("2026-12-15 1432", "# 회의 일정 정리"), "2026-12-15 1432 회의 일정 정리.md");
        assert_eq!(summary_name("2026-12-15 1432", "a/b: c?"), "2026-12-15 1432 ab c.md");
        assert_eq!(summary_name("2026-12-15 1432", "  "), "2026-12-15 1432 대화.md");
        let long = summary_name("s", &"가".repeat(100));
        assert_eq!(long.chars().count(), "s ".len() + 40 + ".md".len());
    }

    #[test]
    fn remind_at_round_trips_through_local_time() {
        let mut item = json!({"text": "x", "remindAt": "2026-12-16 15:00"}).as_object().cloned().unwrap();
        remind_in(&mut item).unwrap();
        assert!(item["remindAt"].is_i64());
        let mut v = Value::Object(item);
        remind_out(&mut v);
        assert_eq!(v["remindAt"], "2026-12-16 15:00");

        let mut bad = json!({"remindAt": "내일 3시"}).as_object().cloned().unwrap();
        assert!(remind_in(&mut bad).is_err());
        let mut clear = json!({"remindAt": null}).as_object().cloned().unwrap();
        remind_in(&mut clear).unwrap(); // null(알림 지움)은 그대로 통과
        assert!(clear["remindAt"].is_null());
    }

    #[test]
    fn notes_are_written_appended_and_kept_out_of_app_files() {
        let root = std::env::temp_dir().join(format!("orbit-assistant-test-{}", new_id()));
        std::fs::create_dir_all(&root).unwrap();
        write_note_file(&root, "비서/기억", "- 커피는 아메리카노", false).unwrap();
        write_note_file(&root, "비서/기억.md", "- 회의는 오후 선호", true).unwrap();
        let text = std::fs::read_to_string(root.join("비서/기억.md")).unwrap();
        assert_eq!(text, "- 커피는 아메리카노\n\n- 회의는 오후 선호");
        assert!(write_note_file(&root, ".settings.json", "{}", false).is_err());
        assert!(write_note_file(&root, "../밖.md", "x", false).is_err());
        assert!(!root.join(".settings.json.md").exists());

        // 기억 메모와 요약이 새 세션의 기억으로 읽힌다
        std::fs::create_dir_all(root.join(SUMMARY_DIR)).unwrap();
        std::fs::write(root.join(SUMMARY_DIR).join("2026-12-15 1432 회의.md"), "회의\n\n- 3시로 정함").unwrap();
        let memory = load_memory(&root);
        assert!(memory.contains("아메리카노") && memory.contains("3시로 정함"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn request_keeps_cacheable_prefix_stable() {
        let a = request_body("claude-opus-5-5", "기억", &[json!({"role": "user", "content": "a"})], false);
        let b = request_body("claude-opus-5-5", "기억", &[json!({"role": "user", "content": "b"})], false);
        assert_eq!(a["system"], b["system"]); // system에 시각 같은 변하는 값이 없어야 캐시가 유지된다
        assert_eq!(a["tools"], b["tools"]);
        assert_eq!(a["fallbacks"], "default");
        assert!(request_body("claude-haiku-5-5", "", &[], false).get("fallbacks").is_none());
        assert_eq!(request_body("m", "", &[], true)["tool_choice"]["type"], "none");
    }

    #[test]
    fn idle_and_http_errors() {
        assert!(!idle_expired(0, IDLE_END_MS - 1));
        assert!(idle_expired(0, IDLE_END_MS));
        assert!(http_error(401, "").contains("API 키"));
        assert!(http_error(400, r#"{"error":{"message":"bad field"}}"#).contains("bad field"));
    }
}
