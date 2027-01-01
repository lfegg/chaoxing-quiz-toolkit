//! An explicit, single-purpose request for the document review dialog.
//! Never return transport errors, URLs, provider error bodies or tokens to the UI.
use reqwest::{header::CONTENT_TYPE, redirect::Policy, Client, RequestBuilder};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::WebviewWindow;
use url::Url;

const LIMIT: usize = 1024 * 1024;
const BAD_ENDPOINT: &str = "请使用 HTTPS 或本机 HTTP 的 /chat/completions 地址，不含凭据、查询或锚点";
const BAD_RESPONSE: &str = "AI 返回格式无效，请检查模型和接口是否兼容";
const TOO_LARGE: &str = "AI 返回内容超过 1 MiB，请减少每批题量";

fn endpoint_url(raw: &str) -> Result<Url, &'static str> {
    if raw.len() > 4096
        || raw.contains(['\\', '@'])
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(BAD_ENDPOINT);
    }
    let url = Url::parse(raw).map_err(|_| BAD_ENDPOINT)?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || (url.scheme() == "http" && local))
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.path().ends_with("/chat/completions")
    {
        return Err(BAD_ENDPOINT);
    }
    Ok(url)
}

fn request(
    endpoint: &str,
    model: &str,
    api_key: &str,
    prompt: &str,
) -> Result<RequestBuilder, &'static str> {
    let url = endpoint_url(endpoint)?;
    if model.trim().is_empty() || model.len() > 256 || model.chars().any(char::is_control) {
        return Err("请检查 AI 模型名称");
    }
    if api_key.len() > 4096 || !api_key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("请检查 API 密钥格式");
    }
    if prompt.trim().is_empty() || prompt.len() > LIMIT {
        return Err("待校验内容为空或超过 1 MiB");
    }
    let body =
        json!({"model": model, "messages": [{"role": "user", "content": prompt}]}).to_string();
    if body.len() > LIMIT {
        return Err("AI 请求超过 1 MiB，请减少每批题量");
    }
    let client = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| "无法初始化 AI 校验连接")?;
    let mut post = client
        .post(url)
        .header(CONTENT_TYPE, "application/json")
        .body(body);
    if !api_key.is_empty() {
        post = post.bearer_auth(api_key);
    }
    Ok(post)
}

fn content(bytes: &[u8]) -> Result<String, &'static str> {
    let data: Value = serde_json::from_slice(bytes).map_err(|_| BAD_RESPONSE)?;
    let choice = data.pointer("/choices/0").ok_or(BAD_RESPONSE)?;
    if choice
        .get("finish_reason")
        .is_some_and(|reason| reason != "stop")
    {
        return Err("AI 校验结果不完整，请减少每批题量或更换模型");
    }
    choice
        .pointer("/message/content")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
        .ok_or(BAD_RESPONSE)
}

fn connection_error(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "AI 校验超时，请重试"
    } else {
        "无法完成 AI 校验，请检查服务地址和网络连接"
    }
}

#[tauri::command]
pub(crate) async fn review_questions(
    window: WebviewWindow,
    endpoint: String,
    model: String,
    api_key: String,
    prompt: String,
) -> Result<String, String> {
    crate::bridge::authorize(&window)?;
    let mut response = request(&endpoint, &model, &api_key, &prompt)?
        .send()
        .await
        .map_err(connection_error)?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("AI 服务请求失败（HTTP {}）", status.as_u16()));
    }
    if response
        .content_length()
        .is_some_and(|len| len > LIMIT as u64)
    {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(connection_error)? {
        if chunk.len() > LIMIT - bytes.len() {
            return Err(TOO_LARGE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    content(&bytes).map_err(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    const API: &str = "https://example.invalid/v1/chat/completions";

    #[test]
    fn endpoint_is_a_direct_chat_service_or_loopback() {
        for url in [
            API,
            "http://127.0.0.1:11434/v1/chat/completions",
            "http://localhost:8080/chat/completions",
            "http://[::1]/chat/completions",
        ] {
            assert!(endpoint_url(url).is_ok());
        }
        for url in [
            "http://example.invalid/chat/completions",
            "https://user:pass@example.invalid/v1/chat/completions",
            "http://localhost.example.invalid/chat/completions",
            "http://localhost@elsewhere.invalid/chat/completions",
            "file:///chat/completions",
            "https://example.invalid/upload",
            "https://example.invalid/chat/completions?key=secret",
            "https://example.invalid/chat/completions#notes",
            "https://example.invalid/chat/completions\n",
        ] {
            assert_eq!(endpoint_url(url).unwrap_err(), BAD_ENDPOINT);
        }
    }

    #[test]
    fn request_has_only_model_and_user_message_and_optional_bearer() {
        let req = request(API, "sample", "secret", "test")
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(req.method(), "POST");
        assert_eq!(req.headers()["authorization"], "Bearer secret");
        let body = req.body().unwrap().as_bytes().unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(body).unwrap(),
            json!({"model": "sample", "messages": [{"role": "user", "content": "test"}]})
        );
        let public = request(API, "sample", "", "test").unwrap().build().unwrap();
        assert!(!public.headers().contains_key("authorization"));
        assert!(request(API, "", "", "test").is_err());
        assert!(request(API, "sample", "abc\nxyz", "test").is_err());
        assert!(request(API, "sample", "", &"a".repeat(LIMIT)).is_err());
    }

    #[test]
    fn review_rejects_partial_invalid_and_blank_responses() {
        for reason in ["length", "tool_calls", "content_filter"] {
            let part = json!({"choices":[{"finish_reason":reason,"message":{"content":"text"}}]});
            assert!(content(part.to_string().as_bytes()).is_err());
        }
        assert_eq!(content(b"not json"), Err(BAD_RESPONSE));
        assert_eq!(content(br#"{"error":"private data"}"#), Err(BAD_RESPONSE));
        assert!(content(br#"{"choices":[{"message":{"content":" "}}]}"#).is_err());
        let complete = br#"{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}"#;
        assert_eq!(content(complete).unwrap(), "ok");
        let compatible = br#"{"choices":[{"message":{"content":"ok"}}]}"#;
        assert_eq!(content(compatible).unwrap(), "ok");
    }
}
