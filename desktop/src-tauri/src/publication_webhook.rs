use crate::{
    CommandResult,
    mcp::{open_secret, seal_secret, token_key},
};
use apirequest_workbench::{StoreEntry, Workspace};
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, State};
use uuid::Uuid;

const STORE: &str = "publication-notifications";

#[derive(Serialize, Deserialize)]
struct Channel {
    id: String,
    name: String,
    url: String,
    format: String,
    enabled: bool,
    secret: String,
}

fn signed_request(
    channel: &Channel,
    payload: &Value,
    card: Option<&Value>,
    timestamp: &str,
) -> CommandResult<(String, Option<String>)> {
    if channel.format == "feishu" {
        let mut body = match card {
            Some(card) => json!({"msg_type":"interactive","card":card}),
            None => {
                json!({"msg_type":"text","content":{"text":"APIRequest Webhook 测试通知\n通知连接正常。"}})
            }
        };
        if !channel.secret.is_empty() {
            let key = hmac::Key::new(
                hmac::HMAC_SHA256,
                format!("{timestamp}\n{}", channel.secret).as_bytes(),
            );
            body["timestamp"] = json!(timestamp);
            body["sign"] = json!(STANDARD.encode(hmac::sign(&key, b"").as_ref()));
        }
        return Ok((body.to_string(), None));
    }
    let body = payload.to_string();
    let signature = (!channel.secret.is_empty()).then(|| {
        let key = hmac::Key::new(hmac::HMAC_SHA256, channel.secret.as_bytes());
        let tag = hmac::sign(&key, format!("{timestamp}.{body}").as_bytes());
        let hex: String = tag.as_ref().iter().map(|x| format!("{x:02x}")).collect();
        format!("sha256={hex}")
    });
    Ok((body, signature))
}

async fn send(channel: &Channel, payload: &Value, card: Option<&Value>) -> CommandResult<Value> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间无效")?
        .as_secs()
        .to_string();
    let (body, signature) = signed_request(channel, payload, card, &timestamp)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法创建通知请求")?;
    let mut request = client
        .post(&channel.url)
        .header("Content-Type", "application/json")
        .header(
            "X-APIRequest-Event-ID",
            payload["eventId"].as_str().ok_or("无效的通知标识")?,
        )
        .body(body);
    if let Some(signature) = signature {
        request = request
            .header("X-APIRequest-Timestamp", timestamp)
            .header("X-APIRequest-Signature", signature);
    }
    let mut response = request
        .send()
        .await
        .map_err(|_| "发送失败，请检查网络和通知地址")?;
    let status = response.status();
    if !status.is_success() {
        return Ok(
            json!({"reason":format!("Webhook HTTP {}", status.as_u16()), "retryable": status.as_u16()==429 || status.is_server_error()}),
        );
    }
    if channel.format == "feishu" {
        let mut data = vec![];
        while let Some(chunk) = response.chunk().await.map_err(|_| "飞书响应读取失败")? {
            if data.len() + chunk.len() > 32768 {
                return Err("飞书响应过大".into());
            }
            data.extend_from_slice(&chunk);
        }
        let result: Value = serde_json::from_slice(&data).map_err(|_| "飞书响应无效")?;
        let code = result["code"]
            .as_i64()
            .or_else(|| result["StatusCode"].as_i64())
            .ok_or("飞书响应缺少结果码")?;
        if code != 0 {
            return Ok(
                json!({"reason":format!("飞书机器人拒收（{code}）"),"retryable":code==11232}),
            );
        }
    }
    Ok(json!({"sent":true}))
}

#[tauri::command]
pub async fn workbench_notification(
    app: AppHandle,
    database: State<'_, Arc<Workspace>>,
    operation: String,
    id: Option<String>,
    input: Option<Value>,
) -> CommandResult<Value> {
    let stored = database
        .store_get("local", STORE, "channels")
        .map_err(|e| e.to_string())?;
    let mut channels: Vec<Channel> = if let Some(Value::String(data)) = stored {
        let raw = open_secret(&token_key(&app, false)?, STORE, &data)?;
        serde_json::from_str(&raw).map_err(|_| "通知配置无效")?
    } else {
        vec![]
    };
    if operation == "list" {
        return Ok(Value::Array(channels.iter().map(|c| json!({
            "id": c.id, "name":c.name,"url":c.url,"format":c.format,"enabled":c.enabled,"hasSecret":!c.secret.is_empty()
        })).collect()));
    }
    let input = input.unwrap_or(Value::Null);
    let found = channels.iter().position(|c| Some(&c.id) == id.as_ref());
    if operation == "send" || operation == "test" {
        let Some(index) = found else {
            return Ok(json!({"skipped":true}));
        };
        let channel = &channels[index];
        if operation == "send" && !channel.enabled {
            return Ok(json!({"skipped":true}));
        }
        if operation == "test" {
            let payload = json!({"event":"automation.webhook_test","eventId":Uuid::new_v4().to_string(),"message":"APIRequest Webhook 测试通知"});
            let result = send(channel, &payload, None).await?;
            if let Some(reason) = result["reason"].as_str() {
                return Err(reason.into());
            }
            return Ok(result);
        }
        return send(
            channel,
            &input["payload"],
            Some(input.get("card").ok_or("缺少通知卡片")?),
        )
        .await;
    }
    if id.is_some() && found.is_none() {
        return Err("通知渠道不存在".into());
    }
    let id = id.unwrap_or_else(|| Uuid::new_v4().to_string());
    if operation == "delete" {
        channels.remove(found.ok_or("通知渠道不存在")?);
    } else if operation == "save" {
        let mut value = match found {
            Some(index) => json!(channels.remove(index)),
            None => json!({"enabled":true,"secret":""}),
        };
        for key in ["name", "url", "format", "enabled", "secret"] {
            if let Some(field) = input.get(key) {
                value[key] = field.clone();
            }
        }
        value["id"] = json!(id);
        let channel: Channel = serde_json::from_value(value).map_err(|_| "通知配置无效")?;
        let url = url::Url::parse(&channel.url).map_err(|_| "无效的通知地址")?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
            || !matches!(channel.format.as_str(), "json" | "feishu")
            || channel.name.trim().is_empty()
            || channel.name.chars().count() > 100
            || channel.url.len() > 4096
            || channel.secret.len() > 4096
            || channels.len() >= 100
        {
            return Err("通知配置无效".into());
        }
        channels.push(channel);
    } else {
        return Err("不支持的操作".into());
    }
    let data = seal_secret(&token_key(&app, true)?, STORE, &json!(channels).to_string())?;
    database
        .store_put(&StoreEntry {
            scope: "local".into(),
            namespace: STORE.into(),
            key: "channels".into(),
            value: json!(data),
        })
        .map_err(|e| e.to_string())?;
    Ok(json!({"id":id}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn channel(format: &str) -> Channel {
        Channel {
            id: "channel".into(),
            name: "Team".into(),
            enabled: true,
            format: format.into(),
            secret: "secret".into(),
            url: String::new(),
        }
    }
    #[test]
    fn json_signs_the_actual_bytes_and_feishu_signs_the_timestamp() {
        let payload = json!({"event":"documentation.updated","title":"订单"});
        let card = json!({"schema":"2.0","body":{"elements":[]}});
        let (body, signature) =
            signed_request(&channel("json"), &payload, Some(&card), "100").unwrap();
        assert_eq!(body, payload.to_string());
        assert_eq!(
            signature.unwrap(),
            "sha256=8ee9b6e572fb8c4b1ada44f86d81faa06194c2b0705df6f504f12804329a7cd6"
        );
        let (body, signature) =
            signed_request(&channel("feishu"), &payload, Some(&card), "100").unwrap();
        assert!(signature.is_none());
        let bot: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(bot["msg_type"], "interactive");
        assert_eq!(bot["card"], card);
        assert_eq!(bot["sign"], "KUnJ8wrVSlQE2kFHpc7kL1u/Kp43Y+UBQpRojlmoDyo=");
        assert!(!body.contains("secret"));
    }

    #[tokio::test]
    async fn checks_feishu_business_code_even_for_http_success() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let mut config = channel("feishu");
        config.url = format!("http://{}/", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut data = [0; 4096];
            let n = stream.read(&mut data).unwrap();
            let request = String::from_utf8_lossy(&data[..n]).to_lowercase();
            assert!(request.contains("x-apirequest-event-id: event"));
            let body = r#"{"code":11232}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        });
        let result = send(&config, &json!({"eventId":"event"}), None)
            .await
            .unwrap();
        assert_eq!(result["retryable"], true);
        assert!(result["reason"].as_str().unwrap().contains("11232"));
        server.join().unwrap();
    }
}
