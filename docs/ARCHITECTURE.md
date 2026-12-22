# Chord Architecture & Module Contracts

## 1. Paths & Zero-eMMC-Wear Policy
- Persistent config & profiles (low-frequency writes):
  - `/etc/config/chord` (UCI config)
  - `/etc/chord/profiles/*.yaml` (user profiles, **never mutated in place**)
  - `/etc/chord/geodata/` (persistent `GeoSite.dat`, `geoip.metadb`, adblock `.mrs` presets)
  - `/etc/chord/ui/` (on-demand downloaded zashboard static assets)
  - `/usr/share/chord/ui/` (optional pre-packaged `chord-ui-zashboard` static assets)
- Runtime tmpfs (RAM-only, zero flash wear):
  - `/tmp/chord/home/` (`concord` `-d` home dir; `ui/` is `mount --bind` from `/usr/share/chord/ui` or `/etc/chord/ui` to avoid symlink refusal; `geodata` / `ruleset` copied or bind-mounted)
  - `/tmp/chord/run/config.yaml` (active compiled runtime config)
  - `/tmp/chord/run/config.yaml.new` (staging config before `concord -t -c` atomic check & `mv` + `SIGHUP`)
  - `/tmp/chord/run/uci-export.json` (JSON snapshot exported by `chord.init` / `rpcd` for `chord-helper`)

## 2. Verified `concord` Core Contracts (M0 Hardware-Verified)
1. **CLI**:
   - Run: `concord run -d /tmp/chord/home -c /tmp/chord/run/config.yaml`
   - Validate: `concord -t -c <file>` (**do NOT pass `-d` to `-t`**); prints JSON `{"warnings":[...]}` or `{"error":"..."}` (exit 1).
   - Hot reload: `kill -HUP <pid>` (invalid YAML keeps previous config active).
2. **Dual-stack Transparent Proxy**:
   - Always emit `allow-lan: true` so `redir-port` / `tproxy-port` bind dual-stack `[::]:port` (IPv4 + IPv6 `SO_ORIGINAL_DST` / `IP6T_SO_ORIGINAL_DST`).
3. **Fake-IP + DNS-Layer Adblock Ordering**:
   - In `fake-ip` mode, `fake-ip-filter` runs **before** `nameserver-policy`.
   - `fake-ip-filter-mode: rule` must be ordered:
     1. User `Allow` overrides -> follow normal routing (exempt from adblock; if direct/local -> `real-ip`, otherwise `fake-ip` ahead of `Block`/Adblock rules so allowed domains are not trapped by `RULE-SET,chord_adblock_*,real-ip`)
     2. User `Direct` overrides -> `real-ip`
     3. User `Proxy` overrides -> `fake-ip` (placed BEFORE `geosite_cn` so CN domains forced to proxy are not intercepted)
     4. User `Block` overrides & enabled Adblock rule-sets (`RULE-SET,<adblock>,real-ip`) -> **`real-ip`** (so they fall through to `nameserver-policy` `rcode://...` instead of getting Fake-IP!)
     5. Private / local / NTP / STUN / Direct `rules:` & `geosite_cn` / `Game_Download_CDN` -> `real-ip`
     6. Fallback: `MATCH,fake-ip`
4. **Real-IP (`redir-host`) Proxied DoH**:
   - Overseas / proxy `nameserver-policy` and default proxy `nameserver` entries append `#<default_proxy_group>` (when `real_ip_proxy_mode == "group_suffix"`), or set `respect-rules: true` (when `"respect_rules"`).
   - Explicit domain keys in `nameserver-policy` take precedence over `rule-set:` keys (used for Adblock `Allow` overrides).
5. **Direct Upstream DNS**:
   - Never hardcode regional ISP DNS. Read `/tmp/resolv.conf.d/resolv.conf.auto` when `auto_isp_dns = 1`; fallback to public DoH (`https://223.5.5.5/dns-query`, `https://1.12.12.12/dns-query`).

## 3. `chord-helper` CLI Contract
Binary: `/usr/bin/chord-helper`
- `chord-helper compile --profile <path> --config-json <path> --output <path> [--resolv <path>]`
  - Reads raw profile YAML (read-only) + UCI JSON config; injects PassWall top overrides (`Direct`/`Proxy`/`Block`/`Allow`, missing proxy group falls back to `MATCH` target group), detects `proxy-groups` cycles, compiles dual-axis DNS (or passes through YAML when `dns.mode == "passthrough"`), writes compiled YAML to `--output`. Prints JSON summary to stdout.
- `chord-helper preview-dns --profile <path> --config-json <path> [--resolv <path>]`
  - Prints JSON `{ "dns_yaml": "...", "fake_ip_filter": [...], "nameserver_policy": {...}, "default_proxy_group": "...", "isp_dns": [...], "warnings": [...] }` without mutating files. Used by LuCI "Import Auto-Derived DNS" & preview.
- `chord-helper list-groups --profile <path>`
  - Prints JSON `{ "groups": ["..."], "match_target": "...", "rule_providers": ["..."] }`.
- `chord-helper daemon --tap-listen <addr:port> --upstream <addr:port> --api-listen <addr:port> [--ring-capacity 2000] [--leases /tmp/dhcp.leases] [--hosts /etc/hosts] [--adblock-domains-hint ...]`
  - Runs UDP+TCP transparent DNS tap (`:1053` -> `127.0.0.1:1054`) preserving real client source IP + in-memory ring buffer + local read-only HTTP JSON API:
    - `GET /api/status` -> `{ "uptime_sec", "total_queries", "blocked_queries", "ring_size", "ring_capacity", "upstream", "tap_listen" }`
    - `GET /api/logs?limit=200&q=&client=&status=` -> `{ "items": [{ "id", "ts", "client_ip", "client_name", "domain", "qtype", "rcode", "status", "answers", "latency_us" }] }`
    - `GET /api/stats` -> `{ "total", "blocked", "block_rate", "hourly": [{ "hour", "total", "blocked" }], "top_domains": [...], "top_blocked": [...], "top_clients": [...] }`
    - `GET /api/devices` -> `{ "devices": [{ "ip", "name", "mac", "queries", "blocked" }] }`

## 4. `rpcd` (`luci.chord`) ubus Methods
- `status`: returns running state of `concord` & `chord-helper`, memory RSS, active profile, `dns.access_mode`, `proxy.mode`, `concord` version, UI availability (`ui_ready`, `ui_source`), nft table status.
- `service_action` `{ action: "start"|"stop"|"restart"|"reload" }`: validates with `concord -t -c`, runs init script / `SIGHUP`.
- `list_profiles`: lists `/etc/chord/profiles/*.yaml` (name, size, mtime, active).
- `get_profile` `{ name }` / `save_profile` `{ name, content }` / `delete_profile` `{ name }`: safe filename validation (`^[A-Za-z0-9._-]+\.yaml$`), rejects path traversal.
- `update_subscription` `{ section }`: downloads subscription URL to staging file, validates with `concord -t -c`, atomically replaces profile.
- `list_groups` `{ profile? }`: calls `chord-helper list-groups`.
- `preview_dns` `{ profile? }`: calls `chord-helper preview-dns`.
- `import_auto_dns`: writes auto-derived DNS into UCI manual fields (only resets/overwrites when requested), sets `manual_dirty='0'` or `'1'` appropriately.
- `quick_override` `{ action: "direct"|"proxy"|"block"|"allow", domain, target_group? }`: adds UCI `override` section, compiles, validates `concord -t -c`, atomically replaces `/tmp/chord/run/config.yaml`, sends `SIGHUP`.
- `dns_logs` `{ limit?, q?, client?, status? }` / `dns_stats` / `dns_devices`: proxies local `chord-helper` HTTP API (`127.0.0.1:1058`).
- `install_ui` / `update_adblock`: downloads `zashboard` to `/etc/chord/ui/` or updates `.mrs` adblock presets to `/etc/chord/geodata/`.
