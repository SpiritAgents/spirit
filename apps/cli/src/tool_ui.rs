use anyhow::anyhow;
use serde_json::{Value, json};

use crate::host_runtime::ToolUiRequest;

pub(crate) fn approval_decision_from_input(message: &str, supports_remember: bool) -> Value {
    let decision = message.trim().to_lowercase();
    match decision.as_str() {
        "y" => json!({ "kind": "allow" }),
        "a" if supports_remember => json!({ "kind": "allow", "remember": "config" }),
        "n" => json!({ "kind": "deny" }),
        _ => json!({
            "kind": "guidance",
            "userMessage": message,
        }),
    }
}

fn extract_code_from_partial_execute_json(arguments_json: &str) -> Option<String> {
    let marker = "\"code\"";
    let start = arguments_json.find(marker)? + marker.len();
    let after = arguments_json.get(start..)?.trim_start();
    let after = after.strip_prefix(':')?.trim_start();
    let after = after.strip_prefix('"')?;
    let mut decoded = String::new();
    let mut chars = after.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('n') => decoded.push('\n'),
                Some('r') => decoded.push('\r'),
                Some('t') => decoded.push('\t'),
                Some('"') => decoded.push('"'),
                Some('\\') => decoded.push('\\'),
                Some('u') => {
                    let hex: String = chars.by_ref().take(4).collect();
                    if hex.len() == 4
                        && let Ok(code) = u32::from_str_radix(&hex, 16)
                        && let Some(c) = char::from_u32(code)
                    {
                        decoded.push(c);
                    }
                }
                Some(other) => decoded.push(other),
                None => break,
            }
        } else if ch == '"' {
            break;
        } else {
            decoded.push(ch);
        }
    }
    if decoded.trim().is_empty() {
        None
    } else {
        Some(decoded)
    }
}

pub(crate) fn tool_request_from_streaming_preview(
    tool_name: &str,
    arguments_json: &str,
) -> ToolUiRequest {
    match serde_json::from_str::<Value>(arguments_json) {
        Ok(arguments) => ToolUiRequest::new(tool_name, arguments),
        Err(_) => {
            let mut object = serde_json::Map::new();
            if tool_name == "execute"
                && let Some(code) = extract_code_from_partial_execute_json(arguments_json)
            {
                object.insert("code".to_string(), Value::String(code));
            }
            ToolUiRequest::new(tool_name, Value::Object(object))
        }
    }
}

pub(crate) fn tool_request_from_host_value(value: Value) -> anyhow::Result<ToolUiRequest> {
    let Value::Object(mut object) = value else {
        return Err(anyhow!("tool request must be a JSON object"));
    };

    let name = object
        .remove("name")
        .and_then(|value| value.as_str().map(ToOwned::to_owned))
        .ok_or_else(|| anyhow!("tool request is missing name"))?;

    Ok(ToolUiRequest::new(name, Value::Object(object)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tool_request_from_host_value_rejects_missing_name() {
        assert!(tool_request_from_host_value(json!({ "path": "src/lib.rs" })).is_err());
    }

    #[test]
    fn tool_request_preserves_unknown_arguments() {
        let request = tool_request_from_host_value(json!({
            "name": "custom_tool",
            "nested": { "count": 2 }
        }))
        .unwrap();
        assert_eq!(request.name, "custom_tool");
        assert_eq!(request.arguments, json!({ "nested": { "count": 2 } }));
    }

    #[test]
    fn approval_decision_from_input_maps_remember_keys() {
        assert_eq!(
            approval_decision_from_input("y", false),
            json!({ "kind": "allow" })
        );
        assert_eq!(
            approval_decision_from_input("a", true),
            json!({ "kind": "allow", "remember": "config" })
        );
        assert_eq!(
            approval_decision_from_input("a", false),
            json!({ "kind": "guidance", "userMessage": "a" })
        );
        assert_eq!(
            approval_decision_from_input("n", false),
            json!({ "kind": "deny" })
        );
        assert_eq!(
            approval_decision_from_input("try a smaller diff", true),
            json!({ "kind": "guidance", "userMessage": "try a smaller diff" })
        );
    }

    #[test]
    fn streaming_preview_extracts_partial_execute_code_only() {
        let exec = tool_request_from_streaming_preview(
            "execute",
            r#"{"code":"const x = 1;\nawait tools.read_file"#,
        );
        assert_eq!(
            exec.arguments.get("code").and_then(Value::as_str),
            Some("const x = 1;\nawait tools.read_file")
        );

        let non_exec = tool_request_from_streaming_preview("read_file", r#"{"path":"foo.rs""#);
        assert!(non_exec.arguments.get("path").is_none());
    }
}
