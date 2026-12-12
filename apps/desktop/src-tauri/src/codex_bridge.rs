use super::{attachment_image, token_count, ModelRequest, ModelTurnResponse, ModelUsage};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    env,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);
const TURN_TIMEOUT: Duration = Duration::from_secs(180);
const IMAGE_MODEL_ERROR: &str = "所选 Codex 模型不可用或不支持图片，请重新选择支持图片的模型";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexModel {
    id: String,
    label: String,
    description: String,
    is_default: bool,
    supports_images: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexStatus {
    available: bool,
    authenticated: bool,
    auth_mode: Option<String>,
    plan_type: Option<String>,
    models: Vec<CodexModel>,
    error: Option<String>,
}

pub(crate) fn codex_status_blocking() -> Result<CodexStatus, String> {
    let executable = match locate_codex_executable() {
        Ok(path) => path,
        Err(error) => {
            return Ok(CodexStatus {
                available: false,
                authenticated: false,
                auth_mode: None,
                plan_type: None,
                models: Vec::new(),
                error: Some(error),
            });
        }
    };
    let mut server = AppServer::start(&executable)?;
    let account = server.request(
        1,
        "account/read",
        json!({ "refreshToken": false }),
        STARTUP_TIMEOUT,
    )?;
    let models = server.request(
        2,
        "model/list",
        json!({ "limit": 20, "includeHidden": false }),
        STARTUP_TIMEOUT,
    )?;
    let account_value = account
        .get("result")
        .and_then(|result| result.get("account"));
    let auth_mode = account_value
        .and_then(|account| account.get("type"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let plan_type = account_value
        .and_then(|account| account.get("planType"))
        .and_then(Value::as_str)
        .map(str::to_string);
    Ok(CodexStatus {
        available: true,
        authenticated: account_value.is_some_and(|account| !account.is_null()),
        auth_mode,
        plan_type,
        models: parse_models(&models),
        error: None,
    })
}

pub(crate) fn codex_completion_blocking(
    request: ModelRequest,
) -> Result<ModelTurnResponse, String> {
    let executable = locate_codex_executable()?;
    let mut server = AppServer::start(&executable)?;
    let models = server.request(
        1,
        "model/list",
        json!({ "limit": 20, "includeHidden": false }),
        STARTUP_TIMEOUT,
    )?;
    let input = build_turn_input(&request, &models)?;
    let cwd = safe_working_directory(request.cwd.as_deref());
    let base_instructions = format!(
        "{}\n\nThis Codex integration is currently conversation-only. Answer the user directly. Do not modify files, run destructive commands, or claim that a file operation succeeded.",
        request.system
    );
    let thread = server.request(
        2,
        "thread/start",
        json!({
            "model": input.model,
            "cwd": cwd,
            "approvalPolicy": "never",
            "sandbox": "read-only",
            "baseInstructions": base_instructions,
            "ephemeral": true,
            "experimentalRawEvents": false,
            "persistExtendedHistory": false
        }),
        STARTUP_TIMEOUT,
    )?;
    let thread_id = result_field(&thread, &["thread", "id"])?
        .as_str()
        .ok_or_else(|| "Codex thread/start returned an invalid thread id".to_string())?
        .to_string();
    input.check_thread_model(&thread)?;
    let effort = normalize_effort(request.reasoning_effort.as_deref());
    let turn = server.request_with_pending(
        3,
        "turn/start",
        json!({
            "threadId": thread_id,
            "input": input.items,
            "model": input.model,
            "effort": effort
        }),
        STARTUP_TIMEOUT,
    )?;
    let deadline = Instant::now() + TURN_TIMEOUT;
    collect_turn_response(&thread_id, turn, || server.receive(deadline))
}

fn collect_turn_response(
    thread_id: &str,
    turn: PendingResponse,
    mut receive: impl FnMut() -> Result<Value, String>,
) -> Result<ModelTurnResponse, String> {
    if turn.response.get("result").is_none() {
        return Err(rpc_error(&turn.response));
    }

    let turn_id = turn.response["result"]["turn"]["id"].as_str();
    let mut content = String::new();
    let mut usage = None;
    let mut pending = turn.pending.into_iter();
    loop {
        let message = match pending.next() {
            Some(message) => message,
            None => receive()?,
        };
        let params = &message["params"];
        match message.get("method").and_then(Value::as_str) {
            Some("item/agentMessage/delta") => {
                if let Some(delta) = params["delta"].as_str() {
                    content.push_str(delta);
                }
            }
            Some("thread/tokenUsage/updated")
                if params["threadId"] == thread_id
                    && turn_id.is_some_and(|id| params["turnId"] == id) =>
            {
                usage = parse_codex_usage(&params["tokenUsage"]).or(usage);
            }
            Some("turn/completed") => {
                let turn = &params["turn"];
                if turn["status"] != "completed" {
                    let detail = turn["error"]["message"]
                        .as_str()
                        .unwrap_or("Codex turn failed");
                    return Err(detail.to_string());
                }
                break;
            }
            _ => {}
        }
    }

    if content.trim().is_empty() {
        return Err("Codex completed the turn without a text response".to_string());
    }
    Ok(ModelTurnResponse {
        content,
        reasoning_content: None,
        tool_calls: Vec::new(),
        usage,
    })
}

struct PendingResponse {
    response: Value,
    pending: Vec<Value>,
}

struct AppServer {
    child: Child,
    stdin: ChildStdin,
    receiver: Receiver<Result<Value, String>>,
}

impl AppServer {
    fn start(executable: &Path) -> Result<Self, String> {
        let mut command = Command::new(executable);
        command
            .args([
                "app-server",
                "-c",
                "service_tier=\"fast\"",
                "-c",
                "mcp_servers={}",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .spawn()
            .map_err(|error| format!("无法启动 Codex App Server：{error}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Codex App Server stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Codex App Server stdout unavailable".to_string())?;
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let result = line.map_err(|error| error.to_string()).and_then(|line| {
                    serde_json::from_str::<Value>(&line).map_err(|error| error.to_string())
                });
                if sender.send(result).is_err() {
                    break;
                }
            }
        });
        let mut server = Self {
            child,
            stdin,
            receiver,
        };
        let initialized = server.request(
            0,
            "initialize",
            json!({
                "clientInfo": {
                    "name": "personal_knowledge_agent",
                    "title": "Personal Knowledge Agent",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
            STARTUP_TIMEOUT,
        )?;
        if initialized.get("result").is_none() {
            return Err(rpc_error(&initialized));
        }
        server.send(json!({ "method": "initialized", "params": {} }))?;
        Ok(server)
    }

    fn send(&mut self, message: Value) -> Result<(), String> {
        serde_json::to_writer(&mut self.stdin, &message).map_err(|error| error.to_string())?;
        self.stdin
            .write_all(b"\n")
            .map_err(|error| error.to_string())?;
        self.stdin.flush().map_err(|error| error.to_string())
    }

    fn request(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        Ok(self
            .request_with_pending(id, method, params, timeout)?
            .response)
    }

    fn request_with_pending(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<PendingResponse, String> {
        self.send(json!({ "method": method, "id": id, "params": params }))?;
        let deadline = Instant::now() + timeout;
        let mut pending = Vec::new();
        loop {
            let message = self.receive(deadline)?;
            if message.get("id").and_then(Value::as_u64) == Some(id) {
                if message.get("error").is_some() {
                    return Err(rpc_error(&message));
                }
                return Ok(PendingResponse {
                    response: message,
                    pending,
                });
            }
            pending.push(message);
        }
    }

    fn receive(&self, deadline: Instant) -> Result<Value, String> {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("Codex request timed out".to_string());
        }
        self.receiver
            .recv_timeout(remaining)
            .map_err(|_| "Codex request timed out".to_string())?
    }
}

impl Drop for AppServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn parse_models(response: &Value) -> Vec<CodexModel> {
    response
        .pointer("/result/data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|model| {
            let id = model.get("id")?.as_str()?.to_string();
            let modalities = model
                .get("inputModalities")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            Some(CodexModel {
                label: model
                    .get("displayName")
                    .and_then(Value::as_str)
                    .unwrap_or(&id)
                    .to_string(),
                description: model
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("Codex model")
                    .to_string(),
                is_default: model
                    .get("isDefault")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                supports_images: modalities
                    .iter()
                    .any(|modality| modality.as_str() == Some("image")),
                id,
            })
        })
        .collect()
}

fn select_model(
    requested: Option<&str>,
    response: &Value,
    requires_images: bool,
) -> Result<String, String> {
    let requested = requested.and_then(|model| model.strip_prefix("codex:"));
    let models = parse_models(response);
    if requires_images {
        let requested = requested
            .filter(|id| !id.trim().is_empty())
            .ok_or(IMAGE_MODEL_ERROR)?;
        return models
            .into_iter()
            .find(|model| model.supports_images && model.id == requested)
            .map(|model| model.id)
            .ok_or_else(|| IMAGE_MODEL_ERROR.to_string());
    }
    let requested = requested.unwrap_or("gpt-5.4");
    if models.iter().any(|model| model.id == requested) {
        return Ok(requested.to_string());
    }
    if let Some(model) = models.iter().find(|model| model.id == "gpt-5.4") {
        return Ok(model.id.clone());
    }
    models
        .iter()
        .find(|model| model.is_default)
        .or_else(|| models.first())
        .map(|model| model.id.clone())
        .ok_or_else(|| "Codex did not report any available models".to_string())
}

struct TurnInput {
    model: String,
    items: Vec<Value>,
    // Keep validated files read-shared on Windows until Codex has consumed the paths.
    image_files: Vec<std::fs::File>,
}

impl TurnInput {
    fn check_thread_model(&self, thread: &Value) -> Result<(), String> {
        if !self.image_files.is_empty()
            && thread.pointer("/result/model").and_then(Value::as_str) != Some(self.model.as_str())
        {
            return Err(IMAGE_MODEL_ERROR.into());
        }
        Ok(())
    }
}

fn build_turn_input(request: &ModelRequest, models: &Value) -> Result<TurnInput, String> {
    let mut images = request
        .attachments
        .iter()
        .flatten()
        .filter(|attachment| attachment.kind == "image")
        .peekable();
    let model = select_model(request.model.as_deref(), models, images.peek().is_some())?;
    let transcript = request
        .messages
        .iter()
        .filter(|message| message.role != "tool")
        .map(|message| format!("{}: {}", message.role, message.content))
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut items = vec![json!({
        "type": "text",
        "text": transcript,
        "text_elements": []
    })];
    let mut image_files = Vec::new();
    for attachment in images {
        let (path, file) = attachment_image::checked_source(attachment)?;
        items.push(json!({ "type": "localImage", "path": path }));
        image_files.push(file);
    }
    Ok(TurnInput {
        model,
        items,
        image_files,
    })
}

fn parse_codex_usage(usage: &Value) -> Option<ModelUsage> {
    // "total" accumulates prior requests, not the current context.
    let last = usage.get("last")?;
    Some(ModelUsage {
        input_tokens: token_count(&last["inputTokens"])?,
        output_tokens: token_count(&last["outputTokens"]),
        context_window: token_count(&usage["modelContextWindow"]).filter(|&size| size > 0),
    })
}

fn result_field<'a>(response: &'a Value, path: &[&str]) -> Result<&'a Value, String> {
    let mut value = response.get("result").ok_or_else(|| rpc_error(response))?;
    for segment in path {
        value = value
            .get(*segment)
            .ok_or_else(|| format!("Codex response is missing result.{}", path.join(".")))?;
    }
    Ok(value)
}

fn rpc_error(response: &Value) -> String {
    response
        .pointer("/error/message")
        .and_then(Value::as_str)
        .unwrap_or("Codex App Server returned an unknown error")
        .to_string()
}

fn normalize_effort(value: Option<&str>) -> &str {
    match value {
        Some("low") => "low",
        Some("high") => "high",
        _ => "medium",
    }
}

fn safe_working_directory(requested: Option<&str>) -> String {
    requested
        .map(PathBuf::from)
        .filter(|path| path.is_dir())
        .or_else(|| env::var_os("USERPROFILE").map(PathBuf::from))
        .or_else(|| env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."))
        .to_string_lossy()
        .to_string()
}

fn locate_codex_executable() -> Result<PathBuf, String> {
    if let Some(path) = env::var_os("KNOWLEDGE_AGENT_CODEX_BIN").map(PathBuf::from) {
        if path.is_file() {
            return Ok(path);
        }
    }
    let app_data = env::var_os("APPDATA")
        .map(PathBuf::from)
        .ok_or_else(|| "APPDATA is unavailable; cannot locate Codex CLI".to_string())?;
    let candidate = app_data
        .join("npm")
        .join("node_modules")
        .join("@openai")
        .join("codex")
        .join("node_modules")
        .join("@openai")
        .join("codex-win32-x64")
        .join("vendor")
        .join("x86_64-pc-windows-msvc")
        .join("codex")
        .join("codex.exe");
    if candidate.is_file() {
        return Ok(candidate);
    }
    Err("未检测到 Codex CLI。请先安装 Codex，或设置 KNOWLEDGE_AGENT_CODEX_BIN。".to_string())
}

#[cfg(test)]
mod attachment_tests;
#[cfg(test)]
mod tests {
    use super::*;

    fn model_response() -> Value {
        json!({
            "result": {
                "data": [
                    {
                        "id": "gpt-5.3-codex",
                        "displayName": "GPT-5.3 Codex",
                        "description": "Default Codex model",
                        "isDefault": true,
                        "inputModalities": ["text", "image"]
                    },
                    {
                        "id": "gpt-5.4",
                        "displayName": "GPT-5.4",
                        "description": "General model",
                        "isDefault": false,
                        "inputModalities": ["text", "image"]
                    }
                ]
            }
        })
    }

    #[test]
    fn codex_usage_reads_early_notifications_without_requiring_a_window() {
        let mut event = usage_event(94);
        event["params"]["tokenUsage"]["modelContextWindow"] = Value::Null;
        let response = synthetic_turn(vec![event], vec![]);
        assert_eq!(
            response["usage"],
            json!({ "inputTokens": 94, "outputTokens": 7 })
        );
    }

    #[test]
    fn codex_usage_keeps_the_latest_valid_snapshot_for_this_turn() {
        let mut other_thread = usage_event(33);
        other_thread["params"]["threadId"] = json!("other");
        let mut other_turn = usage_event(44);
        other_turn["params"]["turnId"] = json!("other");
        let response = synthetic_turn(
            vec![usage_event(10)],
            vec![usage_event(21), other_thread, other_turn, usage_event(-1)],
        );
        assert_eq!(
            response["usage"],
            json!({ "inputTokens": 21, "outputTokens": 7, "contextWindow": 8192 })
        );
    }

    #[test]
    fn codex_usage_omits_invalid_optional_counts() {
        let mut event = usage_event(38);
        event["params"]["tokenUsage"]["last"]["outputTokens"] = json!(1.5);
        event["params"]["tokenUsage"]["modelContextWindow"] = json!(0);
        let response = synthetic_turn(vec![], vec![event]);
        assert_eq!(response["usage"], json!({ "inputTokens": 38 }));
    }

    #[test]
    fn codex_usage_is_optional_and_does_not_use_thread_totals() {
        assert!(synthetic_turn(vec![], vec![]).get("usage").is_none());
        let mut event = usage_event(38);
        event["params"]["tokenUsage"]["last"] = Value::Null;
        assert!(synthetic_turn(vec![], vec![event]).get("usage").is_none());
    }

    fn usage_event(input: i64) -> Value {
        json!({
            "method": "thread/tokenUsage/updated",
            "params": {
                "threadId": "thread-1", "turnId": "turn-1",
                "tokenUsage": {
                    "last": { "inputTokens": input, "outputTokens": 7, "cachedInputTokens": 3 },
                    "total": { "inputTokens": 512, "outputTokens": 40 },
                    "modelContextWindow": 8192
                }
            }
        })
    }

    fn synthetic_turn(mut pending: Vec<Value>, mut events: Vec<Value>) -> Value {
        pending.push(json!({ "method": "item/agentMessage/delta", "params": { "delta": "an" } }));
        let turn = PendingResponse {
            response: json!({ "result": { "turn": { "id": "turn-1" } } }),
            pending,
        };
        events.push(json!({ "method": "item/agentMessage/delta", "params": { "delta": "swer" } }));
        events.push(json!({
            "method": "turn/completed",
            "params": { "threadId": "thread-1", "turn": { "id": "turn-1", "status": "completed" } }
        }));
        let mut events = events.into_iter();
        let response =
            collect_turn_response("thread-1", turn, || Ok(events.next().unwrap())).unwrap();
        assert_eq!(response.content, "answer");
        serde_json::to_value(response).unwrap()
    }

    #[test]
    fn selects_the_requested_codex_model() {
        assert_eq!(
            select_model(Some("codex:gpt-5.3-codex"), &model_response(), false).unwrap(),
            "gpt-5.3-codex"
        );
    }

    #[test]
    fn falls_back_to_a_known_model() {
        assert_eq!(
            select_model(Some("codex:not-installed"), &model_response(), false).unwrap(),
            "gpt-5.4"
        );
    }

    #[test]
    #[ignore = "requires a signed-in local Codex and CODEX_LIVE_IMAGE"]
    fn live_image_round_trip_uses_the_production_bridge() {
        let image_path =
            env::var("CODEX_LIVE_IMAGE").expect("CODEX_LIVE_IMAGE must point to a local image");
        let image = crate::read_agent_attachment(Path::new(&image_path), 0, true)
            .expect("select the original image");
        let request = ModelRequest {
            system: "Answer briefly and only describe what is visible in the supplied image."
                .to_string(),
            messages: vec![super::super::ModelMessage {
                role: "user".to_string(),
                content: "What kind of application interface is visible?".to_string(),
                tool_call_id: None,
                tool_calls: None,
                reasoning_content: None,
            }],
            model: Some("codex:gpt-5.4".to_string()),
            cwd: None,
            attachments: Some(vec![image]),
            thinking: Some(false),
            reasoning_effort: Some("low".to_string()),
            tools: None,
        };

        let response = codex_completion_blocking(request).expect("Codex image turn should succeed");
        assert!(!response.content.trim().is_empty());
        eprintln!("Codex image response: {}", response.content);
    }
}
