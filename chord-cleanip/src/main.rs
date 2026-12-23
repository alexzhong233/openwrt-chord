mod audit;
mod config;
mod http;
mod monitor;
mod parse;
mod store;

use serde_json::json;
use std::path::Path;

const USAGE: &str = r#"chord-cleanip <command> [options]

Commands:
  audit        --config <json>
  monitor      --config <json>
  test-notify  --config <json> [--channel all|dingtalk|telegram]
  query-agg    --dir <path> --kind hits|dns|errs [--q <filter>] [--page <n>] [--page-size <n>]
"#;

fn parse_flags(args: &[String]) -> Result<Vec<(String, String)>, String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        if !arg.starts_with("--") || arg == "--" {
            return Err(format!("unexpected argument '{arg}'"));
        }
        let body = &arg[2..];
        if let Some((k, v)) = body.split_once('=') {
            if k.is_empty() {
                return Err("empty flag name".into());
            }
            out.push((k.to_string(), v.to_string()));
            i += 1;
        } else {
            if body.is_empty() {
                return Err("empty flag name".into());
            }
            if i + 1 >= args.len() {
                return Err(format!("missing value for --{body}"));
            }
            out.push((body.to_string(), args[i + 1].clone()));
            i += 2;
        }
    }
    Ok(out)
}

fn get_flag(flags: &[(String, String)], name: &str) -> Option<String> {
    flags
        .iter()
        .rev()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.clone())
}

fn require_flag(flags: &[(String, String)], name: &str) -> Result<String, String> {
    get_flag(flags, name).ok_or_else(|| format!("missing required --{name}"))
}

fn cmd_query_agg(flags: &[(String, String)]) -> Result<(), String> {
    let dir = require_flag(flags, "dir")?;
    let kind = get_flag(flags, "kind").unwrap_or_else(|| "hits".to_string());
    let filter = get_flag(flags, "q").unwrap_or_default();
    let page = get_flag(flags, "page")
        .map(|s| s.trim().parse::<usize>())
        .transpose()
        .map_err(|_| "invalid --page value".to_string())?
        .unwrap_or(1);
    let page_size = get_flag(flags, "page-size")
        .map(|s| s.trim().parse::<usize>())
        .transpose()
        .map_err(|_| "invalid --page-size value".to_string())?
        .unwrap_or(25);
    let result = store::query_agg(Path::new(&dir), &kind, &filter, page, page_size)?;
    let line = serde_json::to_string(&result)
        .map_err(|e| format!("unable to serialize query result: {e}"))?;
    println!("{line}");
    Ok(())
}

fn cmd_test_notify(flags: &[(String, String)]) -> Result<i32, (i32, String)> {
    let config_path = require_flag(flags, "config").map_err(|e| (2, e))?;
    let channel_raw = get_flag(flags, "channel").unwrap_or_else(|| "all".to_string());
    let channel = audit::NotifyChannel::parse(&channel_raw).map_err(|e| (2, e))?;
    match audit::run_test_notify(&config_path, channel) {
        Ok((ok, report)) => {
            let line = serde_json::to_string(&report)
                .map_err(|e| (1, format!("unable to serialize test-notify result: {e}")))?;
            println!("{line}");
            Ok(if ok { 0 } else { 1 })
        }
        Err(e) => Err((1, e)),
    }
}

fn dispatch(args: &[String]) -> Result<i32, (i32, String)> {
    if args.len() < 2 {
        return Err((2, USAGE.to_string()));
    }
    let cmd = args[1].as_str();
    if matches!(cmd, "-h" | "--help" | "help") {
        print!("{USAGE}");
        return Ok(0);
    }
    let flags = parse_flags(&args[2..]).map_err(|e| (2, e))?;
    if cmd == "test-notify" {
        return cmd_test_notify(&flags);
    }
    let result = match cmd {
        "audit" => match require_flag(&flags, "config") {
            Ok(config_path) => audit::run_audit(&config_path),
            Err(e) => Err(e),
        },
        "monitor" => match require_flag(&flags, "config") {
            Ok(config_path) => monitor::run_monitor(&config_path),
            Err(e) => Err(e),
        },
        "query-agg" => cmd_query_agg(&flags),
        other => Err(format!("unknown command '{other}'\n{USAGE}")),
    };
    match result {
        Ok(()) => Ok(0),
        Err(e) => Err((1, e)),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match dispatch(&args) {
        Ok(code) => std::process::exit(code),
        Err((code, message)) => {
            if code == 2 {
                eprintln!("{message}");
            } else {
                let err = json!({"ok": false, "error": message});
                eprintln!(
                    "{}",
                    serde_json::to_string(&err).unwrap_or_else(|_| "{\"ok\":false}".into())
                );
            }
            std::process::exit(code);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strs(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_flag_forms_and_reports_help() {
        let flags = parse_flags(&strs(&[
            "--dir",
            "/tmp/x",
            "--kind=hits",
            "--page",
            "2",
        ]))
        .unwrap();
        assert_eq!(get_flag(&flags, "dir").as_deref(), Some("/tmp/x"));
        assert_eq!(get_flag(&flags, "kind").as_deref(), Some("hits"));
        assert_eq!(dispatch(&strs(&["chord-cleanip", "--help"])), Ok(0));
        assert!(parse_flags(&strs(&["--flag"])).is_err());
    }

    #[test]
    fn test_notify_validates_config_and_channel_flags() {
        let missing_cfg = dispatch(&strs(&["chord-cleanip", "test-notify"]));
        assert_eq!(missing_cfg.unwrap_err().0, 2);

        let bad_channel = dispatch(&strs(&[
            "chord-cleanip",
            "test-notify",
            "--config",
            "/tmp/nonexistent-chord-cleanip.json",
            "--channel",
            "slack",
        ]));
        assert_eq!(bad_channel.unwrap_err().0, 2);
    }
}
