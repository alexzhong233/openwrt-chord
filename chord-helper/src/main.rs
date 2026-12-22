mod collector;
mod compiler;
mod config;

use collector::{DaemonOptions, HintSet};
use compiler::CompileError;
use config::ChordConfig;
use serde_json::json;
use std::path::{Path, PathBuf};

const USAGE: &str = r#"chord-helper <command> [options]

Commands:
  compile      --profile <path> --config-json <path> --output <path> [--resolv <path>]
               [--overrides-dir /etc/chord/overrides.d]
  preview-dns  --profile <path> --config-json <path> [--resolv <path>]
               [--overrides-dir /etc/chord/overrides.d]
  list-groups  --profile <path>
  daemon       --tap-listen <addr:port> --upstream <addr:port> --api-listen <addr:port>
               [--ring-capacity 2000] [--leases /tmp/dhcp.leases] [--hosts /etc/hosts]
               [--adblock-domains-hint <path-or-list>]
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

fn get_all_flags(flags: &[(String, String)], name: &str) -> Vec<String> {
    flags
        .iter()
        .filter(|(k, _)| k == name)
        .map(|(_, v)| v.clone())
        .collect()
}

fn require_flag(flags: &[(String, String)], name: &str) -> Result<String, String> {
    get_flag(flags, name).ok_or_else(|| format!("missing required --{name}"))
}

const DEFAULT_OVERRIDES_DIR: &str = "/etc/chord/overrides.d";

fn load_config(path: &str) -> Result<ChordConfig, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("unable to read config JSON {path}: {e}"))?;
    ChordConfig::from_json_str(text.trim_start_matches('\u{FEFF}'))
}

fn load_profile(path: &str) -> Result<String, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("unable to read profile {path}: {e}"))?;
    Ok(text.trim_start_matches('\u{FEFF}').to_string())
}

fn print_json(value: &serde_json::Value) {
    match serde_json::to_string_pretty(value) {
        Ok(s) => println!("{s}"),
        Err(_) => println!("{}", value),
    }
}

fn error_json(message: impl std::fmt::Display) -> serde_json::Value {
    json!({"ok": false, "error": message.to_string()})
}

fn cmd_compile(flags: &[(String, String)]) -> Result<(), String> {
    let profile_path = require_flag(flags, "profile")?;
    let config_path = require_flag(flags, "config-json")?;
    let output_path = require_flag(flags, "output")?;
    let resolv_path = get_flag(flags, "resolv");
    let overrides_dir =
        get_flag(flags, "overrides-dir").unwrap_or_else(|| DEFAULT_OVERRIDES_DIR.into());

    let mut cfg = load_config(&config_path)?;
    cfg.load_addons(Path::new(&overrides_dir));
    let profile_yaml = load_profile(&profile_path)?;
    let resolv = resolv_path.as_deref().map(Path::new);
    let outcome = compiler::compile_yaml(&profile_yaml, &cfg, resolv)
        .map_err(|e| compile_error_message(&e))?;

    let out_path = Path::new(&output_path);
    if let Some(parent) = out_path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("unable to create output directory {}: {e}", parent.display()))?;
        }
    }
    std::fs::write(out_path, outcome.yaml.as_bytes())
        .map_err(|e| format!("unable to write output {output_path}: {e}"))?;

    let mut summary = outcome.summary_json();
    if let Some(obj) = summary.as_object_mut() {
        obj.insert("output".into(), json!(output_path));
    }
    print_json(&summary);
    Ok(())
}

fn compile_error_message(e: &CompileError) -> String {
    match e {
        CompileError::ProxyGroupCycle(cycles) => format!(
            "proxy-groups cycle detected: {}",
            cycles
                .iter()
                .map(|c| c.join(" -> "))
                .collect::<Vec<_>>()
                .join("; ")
        ),
        other => other.to_string(),
    }
}

fn cmd_preview_dns(flags: &[(String, String)]) -> Result<(), String> {
    let profile_path = require_flag(flags, "profile")?;
    let config_path = require_flag(flags, "config-json")?;
    let resolv_path = get_flag(flags, "resolv");
    let overrides_dir =
        get_flag(flags, "overrides-dir").unwrap_or_else(|| DEFAULT_OVERRIDES_DIR.into());

    let mut cfg = load_config(&config_path)?;
    cfg.load_addons(Path::new(&overrides_dir));
    let profile_yaml = load_profile(&profile_path)?;
    let resolv = resolv_path.as_deref().map(Path::new);
    let preview = compiler::preview_dns_yaml(&profile_yaml, &cfg, resolv)
        .map_err(|e| e.to_string())?;
    print_json(&preview.to_json());
    Ok(())
}

fn cmd_list_groups(flags: &[(String, String)]) -> Result<(), String> {
    let profile_path = require_flag(flags, "profile")?;
    let profile_yaml = load_profile(&profile_path)?;
    let value = compiler::list_groups_yaml(&profile_yaml).map_err(|e| e.to_string())?;
    print_json(&value);
    Ok(())
}

fn cmd_daemon(flags: &[(String, String)]) -> Result<(), String> {
    let tap_listen = require_flag(flags, "tap-listen")?;
    let upstream = require_flag(flags, "upstream")?;
    let api_listen = require_flag(flags, "api-listen")?;
    let ring_capacity = match get_flag(flags, "ring-capacity") {
        Some(s) => s
            .trim()
            .parse::<usize>()
            .ok()
            .filter(|v| *v > 0)
            .ok_or_else(|| format!("invalid --ring-capacity '{s}'"))?,
        None => 2000,
    };
    let leases_path = PathBuf::from(
        get_flag(flags, "leases").unwrap_or_else(|| "/tmp/dhcp.leases".into()),
    );
    let hosts_path =
        PathBuf::from(get_flag(flags, "hosts").unwrap_or_else(|| "/etc/hosts".into()));

    let mut hints = HintSet::new();
    for value in get_all_flags(flags, "adblock-domains-hint") {
        let extra = HintSet::from_cli_value(&value);
        hints.union(&extra);
    }

    let opts = DaemonOptions {
        tap_listen,
        upstream,
        api_listen,
        ring_capacity,
        leases_path,
        hosts_path,
        adblock_hints: hints,
    };

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("failed to create tokio runtime: {e}"))?;
    rt.block_on(collector::run_daemon(opts))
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
    let result = match cmd {
        "compile" => cmd_compile(&flags),
        "preview-dns" => cmd_preview_dns(&flags),
        "list-groups" => cmd_list_groups(&flags),
        "daemon" => cmd_daemon(&flags),
        other => Err(format!(
            "unknown command '{other}'\n{USAGE}"
        )),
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
            let is_usage = code == 2;
            if is_usage {
                eprintln!("{message}");
            } else {
                eprintln!(
                    "{}",
                    serde_json::to_string(&error_json(message))
                        .unwrap_or_else(|_| "{\"ok\":false}".into())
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
    fn parses_flag_forms() {
        let flags = parse_flags(&strs(&[
            "--profile",
            "a.yaml",
            "--config-json=b.json",
            "--output",
            "out.yaml",
        ]))
        .unwrap();
        assert_eq!(get_flag(&flags, "profile").as_deref(), Some("a.yaml"));
        assert_eq!(get_flag(&flags, "config-json").as_deref(), Some("b.json"));
        assert_eq!(get_flag(&flags, "output").as_deref(), Some("out.yaml"));
        assert_eq!(get_flag(&flags, "missing"), None);
    }

    #[test]
    fn rejects_malformed_flags() {
        assert!(parse_flags(&strs(&["positional"])).is_err());
        assert!(parse_flags(&strs(&["--flag"])).is_err());
        assert!(parse_flags(&strs(&["--=x"])).is_err());
    }

    #[test]
    fn repeated_flags_are_collected() {
        let flags = parse_flags(&strs(&[
            "--adblock-domains-hint",
            "a.test",
            "--adblock-domains-hint",
            "b.test",
        ]))
        .unwrap();
        assert_eq!(
            get_all_flags(&flags, "adblock-domains-hint"),
            vec!["a.test", "b.test"]
        );
        assert_eq!(
            get_flag(&flags, "adblock-domains-hint").as_deref(),
            Some("b.test")
        );
    }

    #[test]
    fn missing_required_flag_is_reported() {
        let flags = parse_flags(&strs(&["--profile", "a.yaml"])).unwrap();
        let err = require_flag(&flags, "config-json").unwrap_err();
        assert!(err.contains("--config-json"));
    }

    #[test]
    fn unknown_command_returns_error_code() {
        let err = dispatch(&strs(&["chord-helper", "nope"])).unwrap_err();
        assert_eq!(err.0, 1);
        assert!(err.1.contains("unknown command"));
    }

    #[test]
    fn help_returns_zero() {
        assert_eq!(dispatch(&strs(&["chord-helper", "--help"])), Ok(0));
    }
}
