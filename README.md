# Chord

> [!IMPORTANT]
> **抢先体验（Early Access）说明**：Chord 目前处于早期公测阶段，核心主链路（双栈透明代理、双轴 DNS、单核去广告、LuCI 双语管理与两大插件）已在 OpenWrt 25.12 (`qualcommax/ipq60xx`) 等环境完成实机验证，但仍可能存在边缘环境兼容问题或未覆盖的 Bug。建议首次试用前备份路由器配置，欢迎通过 [Issues](https://github.com/alexzhong233/openwrt-chord/issues) 反馈设备型号、OpenWrt 版本与复现日志！

面向 OpenWrt 22.03 / 24.10 / 25.12 的轻量级透明代理与智能 DNS 分流套件。以单个 [Concord](https://github.com/concord-net/concord) Rust 核心完成双栈透明代理、双轴 DNS、Fake-IP / Redir-Host 分流、DNS 层单核去广告与实时可观测性采集，搭配 LuCI 原生双语界面、预打包 Zashboard 面板、Tailscale 用户态 `tsnet` 接入及模块化可选插件。

![License](https://img.shields.io/badge/license-MIT-green)
![OpenWrt](https://img.shields.io/badge/OpenWrt-22.03%20%7C%2024.10%20%7C%2025.12-blue)
![Rust](https://img.shields.io/badge/Core%20%26%20Helper-Rust-orange)
![Status](https://img.shields.io/badge/status-Early%20Access-amber)

## 界面预览

| 概览与内核更新 | 单核去广告与实时 DNS 查询 |
| :---: | :---: |
| ![Chord 概览](docs/screenshots/overview.jpg) | ![广告与实时日志](docs/screenshots/adblock.jpg) |
| **游戏 CDN 优选（内置三网/东亚候选与实时 MB/s 测速）** | **纯净 IP 体检（S/A/B/D 评级与 AI/流媒体解锁）** |
| ![游戏 CDN 加速](docs/screenshots/xbox.jpg) | ![纯净 IP 与分析](docs/screenshots/cleanip.jpg) |

## 目录

- [界面预览](#界面预览)
- [安装与快速上手](#安装与快速上手)
- [特性亮点](#特性亮点)
- [架构拓扑](#架构拓扑)
- [分包说明](#分包说明)
- [DNAT 模式与独占 `:53` 模式](#dnat-模式与独占-53-模式)
- [双轴 DNS 与置顶覆写](#双轴-dns-与置顶覆写)
- [单核去广告与零 eMMC 磨损设计](#单核去广告与零-emmc-磨损设计)
- [发展规划（Roadmap）](#发展规划roadmap)
- [本地编译与开发指南](#本地编译与开发指南)
- [持续集成与上游同步](#持续集成与上游同步)
- [致谢与开源灵感](#致谢与开源灵感)
- [参与贡献与问题反馈](#参与贡献与问题反馈)
- [许可证](#许可证)

## 安装与快速上手

### 1. 一键安装脚本（推荐）

脚本（[install.sh](install.sh)）会自动识别 OpenWrt 版本（`22.03` / `24.10` / `25.12`）、CPU 架构与包管理器（`apk` / `opkg`），下载对应整包、校验 `SHA256SUMS` 并完成安装：

```sh
# 方式 A：直连 GitHub
curl -fsSL https://raw.githubusercontent.com/alexzhong233/openwrt-chord/main/install.sh | sh

# 方式 B：中国大陆使用 GitHub 镜像加速
curl -fsSL https://ghfast.top/https://raw.githubusercontent.com/alexzhong233/openwrt-chord/main/install.sh | MIRROR=https://ghfast.top/ sh
```

常用可选参数（通过 `sh -s -- <参数>` 传入）：

```sh
# 仅安装主套件 + LuCI 中文 + Zashboard（跳过 Tailscale / 游戏 CDN / 纯净 IP 插件）
curl -fsSL https://raw.githubusercontent.com/alexzhong233/openwrt-chord/main/install.sh | sh -s -- --minimal

# 按需跳过单个插件，或指定版本 / 仅演练探测（不下载不安装）
curl -fsSL https://raw.githubusercontent.com/alexzhong233/openwrt-chord/main/install.sh | sh -s -- --no-tsnet --no-cleanip --version v0.0.1
curl -fsSL https://raw.githubusercontent.com/alexzhong233/openwrt-chord/main/install.sh | sh -s -- --dry-run
```

> 建议固件具备 `nftables` 透明代理相关内核模块与 `dnsmasq-full`；如路由器没有 `curl`，可先执行 `uclient-fetch -O /tmp/chord-install.sh <脚本URL> && sh /tmp/chord-install.sh`。

### 2. 手动离线安装

[GitHub Releases](https://github.com/alexzhong233/openwrt-chord/releases) 按 **OpenWrt 版本 × CPU 架构标签** 提供开箱整包（每个 `.tar.gz` 内含全套 9 个 `.ipk` / `.apk` 包，并附带 `SHA256SUMS`）：

| OpenWrt 版本 | 包格式 | 已提供架构标签（执行 `opkg print-architecture` 或 `apk --print-arch` 核对） |
| --- | --- | --- |
| 22.03 | `.ipk`（`opkg`） | `x86_64`、`aarch64_generic`、`aarch64_cortex-a53` |
| 24.10 | `.ipk`（`opkg`） | `x86_64`、`aarch64_generic`、`aarch64_cortex-a53`、`aarch64_cortex-a72` |
| 25.12 | `.apk`（`apk`） | `x86_64`、`aarch64_generic`、`aarch64_cortex-a53`、`aarch64_cortex-a72` |

> 说明：`aarch64_cortex-a53` 适用于高通 IPQ60xx/IPQ807x、联发科 MT7981/MT7986（Filogic）等绝大多数 ARM64 硬路由；`aarch64_cortex-a72` 适用于树莓派 4B / NanoPi R4S 等；`aarch64_generic` 适用于 ARM64 软路由/虚拟机；`luci-*`、`chord-ui-zashboard`、`chord-addon-xbox` 为全架构通用包。

```sh
mkdir -p /tmp/chord-pkg && tar -xzf chord-openwrt-*.tar.gz -C /tmp/chord-pkg
cd /tmp/chord-pkg

# OpenWrt 22.03 / 24.10 (.ipk)
opkg install ./*.ipk

# OpenWrt 25.12 (.apk)
apk add --allow-untrusted ./*.apk
```

### 3. 导入配置并启动

1. 打开 LuCI，进入 **服务 -> Chord**。
2. 在 **配置文件** 页上传/粘贴 YAML，或添加订阅地址并拉取（原始订阅只读不改写）。
3. 在 **概览** 页勾选「启用 Chord 服务并开机自启」并点击 **保存并应用**（或通过 CLI 启动）：

```sh
/etc/init.d/chord enable
uci set chord.global.enabled='1' && uci commit chord
/etc/init.d/chord restart
```

> 默认 `dns.access_mode='dnat'`、`adblock.enabled='1'`，入站接口默认仅代理 `lan`（`br-lan`）；如需同时代理 WireGuard（如 `wg0`）等其他内网接口，可在 LuCI「代理 -> 入站接口」中添加。

## 特性亮点

- **单核架构**：仅运行一个 `concord` 核心即可完成透明代理、规则分流、Fake-IP/Redir-Host 与 DNS 层去广告，无需再叠加额外的去广告核心。
- **双栈透明代理**：TCP 与 UDP 转发模式独立可配（TCP 支持 `disabled` / `redirect` / `tproxy`，UDP 支持 `disabled` / `tproxy`），支持入站接口多选、本机 `cgroupv2` / `user` / `group` 排除与按设备 ACL。
- **全局 GitHub 镜像站**：统一配置 `chord.global.github_mirror`，自动覆盖 Zashboard 面板下载、Concord 内核更新、`.mrs` 广告规则拉取与游戏 CDN 在线节点导入。
- **双轴 DNS**：直连 DNS 与代理 DNS 分离配置；在 Redir-Host 模式下支持代理组后缀与 `respect-rules` 两种代理 DNS 绑定方式。
- **置顶覆写**：兼容 PassWall 风格的 `Direct` / `Proxy` / `Block` / `Allow` 覆写，在编译阶段以最高优先级注入，避免被内置规则覆盖。
- **DNS 可观测性**：内置 DNS Tap（UDP/TCP），保留真实客户端源 IP，提供内存环形日志、实时统计与设备维度视图，调用方通过本地只读 HTTP API 或 LuCI 查看。
- **零 eMMC 磨损设计**：运行时配置、日志与缓存全部位于 tmpfs；用户配置只读不原位修改，更新采用“暂存校验 + 原子替换 + 热重载”流程。
- **原子热更新**：新配置经 `concord -t -c` 校验通过后才原子替换并发送 `SIGHUP`；校验失败时旧配置继续生效。
- **低资源占用**：`chord-helper` 使用 Rust 编写并静态链接 musl，发布二进制体积严格小于 3 MB。
- **完整 Web 管理**：LuCI 原生界面负责配置、订阅、**编译与注入预览**（最终合并 YAML 按段脱敏查看、`/etc/chord/overrides.d/` 插件注入清单及一键 `concord -t` 校验）、分流预览、实时日志与统计；Zashboard 面板既可离线预装，也可按需下载更新。
- **Tailscale 用户态接入**：安装可选运行库 `chord-tsnet` 后，可在 LuCI `Tailscale` 页面完整配置 Concord 原生 `mesh.tailscale`（支持官方 Tailscale 与 Headscale 自建控制面、预授权密钥或一键交互登录链接、Exit Node、Dialer Proxy 前置代理、入站 TCP/UDP 端口放行、自动将 `/etc/chord/tsnet` 持久化绑定挂载进 tmpfs 主目录，并可直接在覆写中路由至内置 `TAILSCALE` 出站），无需内核 `tun` 设备。

## 架构拓扑

```mermaid
flowchart TB
    subgraph LAN["局域网客户端"]
        CLIENT["终端设备<br/>IPv4 / IPv6"]
    end

    subgraph ROUTER["OpenWrt 路由器"]
        DNSMASQ["dnsmasq<br/>DHCP / RA / 本地解析"]
        NFT["nftables<br/>DNAT / TProxy / bypass cgroup"]
        LUCI["luci-app-chord<br/>LuCI 页面 + rpcd: luci.chord"]
        TSNET["chord-tsnet<br/>用户态 tsnet 接入"]
        UI["chord-ui-zashboard<br/>Zashboard 静态资源"]

        subgraph RUNTIME["Chord 运行时（tmpfs: /tmp/chord）"]
            TAP["DNS Tap<br/>UDP/TCP :1053"]
            CORE["concord 核心<br/>redir :7891 / tproxy :7892<br/>mixed :7890 / DNS :1054"]
            HELPER["chord-helper<br/>YAML 编译 / DNS 采集 / 本地 API"]
            RULES["规则集<br/>GeoSite / GeoIP / .mrs 广告规则"]
        end
    end

    subgraph UPSTREAM["上游网络"]
        DIRECT["直连 DNS 轴<br/>自动读取 resolv.auto / 公共 DoH"]
        PROXY["代理 DNS 轴<br/>代理组 DoH"]
        INTERNET["互联网"]
    end

    CLIENT -->|"DNS :53"| DNSMASQ
    CLIENT -->|"业务流量"| NFT
    DNSMASQ -->|"转发 DNS"| TAP
    TAP --> HELPER
    TAP --> CORE
    CORE --> RULES
    NFT --> CORE
    CORE -->|"直连"| DIRECT
    CORE -->|"代理"| PROXY
    PROXY --> INTERNET
    DIRECT --> INTERNET
    LUCI --> HELPER
    LUCI --> CORE
    UI --> LUCI
    TSNET --> CORE
```

运行时数据流：

1. 局域网流量由 `nftables` 按模式重定向到 `concord` 的 `redir` / `tproxy` 端口；`bypass_cgroup` 中的服务（如 `dnsmasq`、`sysntpd`、`tailscale`、`netbird` 等）不进入代理循环。
2. DNS 请求根据接入模式进入 Chord：DNAT 模式下由 Chord DNS Tap 在 `:1053` 接收并转发至核心 `:1054`；独占 `:53` 模式下由 Chord 直接监听 `:53`，`dnsmasq` 退回备用端口。
3. `concord` 加载编译后的运行时配置与规则集，按 Fake-IP / Real-IP 规则完成直连或代理分流。
4. `chord-helper` 负责只读解析用户 Profile、注入覆写与双轴 DNS 规则、输出编译配置，并运行 DNS Tap 采集与本地只读 API（默认 `127.0.0.1:1058`）。
5. `luci-app-chord.rpcd` 通过 ubus 暴露配置、订阅、覆写、日志、统计、设备、UI 与规则更新能力。

## 分包说明

| 包名 | 定位 | 主要内容 |
| --- | --- | --- |
| `chord` | 核心整合包 | UCI 配置 `/etc/config/chord`、服务脚本 `/etc/init.d/chord`、nftables 转发与 bypass 规则、`chord-helper` 二进制（YAML 编译器、DNS Tap 与采集 API）、`/tmp/chord` 运行时目录编排、`concord` 生命周期管理 |
| `chord-tsnet` | Tailnet 用户态运行库（可选） | 提供 Concord 内置用户态 `tsnet` 所需的 `/usr/bin/libconcord_tsnet.so`，与 Chord 的 UCI `tailscale` 配置、`/etc/chord/tsnet` 持久化挂载及 LuCI `Tailscale` 页面配合，实现无需内核 `tun` 设备的 Tailnet/Headscale 接入 |
| `chord-ui-zashboard` | 预打包前端资源 | 将 Zashboard 静态资源安装到 `/usr/share/chord/ui`，断网或纯内网环境也可直接使用面板；同时支持在 LuCI 中按需更新到 `/etc/chord/ui` |
| `luci-app-chord` | 管理界面与后端 | LuCI 菜单/视图/ACL（标准英文源 `msgid`、统一原生单层卡片与自动消失浮动提示、全局 GitHub 镜像与内核安全更新、大白话双轴 DNS、内核最终路由 `rules:` 分色预览、自定义 `.mrs` 与手动拉黑/放行管理、单页配置管理 + **编译与注入预览**、拆分 TCP/UDP 与设备 ACL、Tailscale 用户态页）与 `rpcd` 后端 `luci.chord` |
| `luci-i18n-chord-zh-cn` | 简体中文语言包 | 由 `po/zh_Hans/chord.po` 编译生成的 `/usr/lib/lua/luci/i18n/chord.zh-cn.lmo`，与 `luci-app-chord` 配合实现中/英双语自动切换 |
| `chord-addon-xbox` | 游戏 CDN 加速插件（可选） | 支持 Xbox / MS Store / PlayStation / Nintendo Switch / EA / Battle.net 公共 CDN 加速、全局零进程融合模式（`/etc/chord/overrides.d/`）或按设备隔离模式（`/etc/chord/nft.d/`）、内置三网/东亚精选候选与在线节点导入、绕过透明代理两阶段 8 MiB 真直连测速、一键优选填入主/备 IP 与卡片点击单平台 `MB/s` 测速（含简体中文语言包 `luci-i18n-chord-xbox-zh-cn`） |
| `chord-addon-cleanip` | 纯净 IP 体检与聚合统计插件（可选） | 基于静态 musl Rust 二进制 `chord-cleanip`：隔离 `concord` 实例并发检测节点出口 IPv4/IPv6、GeoIP/ASN、IP 类型、S/A/B/C/D 纯净度分级、AI/流媒体解锁、原生表格结果与聚合分析；高危“更新纯净 Provider 组”默认关闭且仅通过独立 YAML 覆写注入，绝不修改原始订阅（含简体中文语言包 `luci-i18n-chord-cleanip-zh-cn`） |

主要持久化路径：

- `/etc/config/chord`：UCI 主配置。
- `/etc/chord/profiles/*.yaml`：用户配置，只读使用，绝不在原位修改。
- `/etc/chord/geodata/`：持久化 `GeoSite.dat`、`geoip.metadb` 与广告规则 `.mrs` 预设。
- `/etc/chord/ui/` 与 `/usr/share/chord/ui/`：按需下载或预打包的 Zashboard 静态资源。
- `/etc/chord/overrides.d/*.json` 与 `/etc/chord/nft.d/*.nft`：供可选扩展插件挂载的覆写/静态 hosts 与防火墙 drop-in 目录（sysupgrade 保留）。
- `/etc/chord/tsnet/`：Tailscale 用户态节点持久化目录（权限 `0700`，sysupgrade 保留）；启用非临时模式时以 `mount --bind` 映射到 `/tmp/chord/home/tsnet`，兼顾零磨损与重启不掉登录态。

主要运行时路径（全部位于 tmpfs）：

- `/tmp/chord/home/`：`concord` 运行主目录。
- `/tmp/chord/run/config.yaml`：当前生效的编译配置。
- `/tmp/chord/run/config.yaml.new`：待校验的暂存配置。
- `/tmp/chord/run/uci-export.json`：供 `chord-helper` 与 `rpcd` 使用的配置快照。

## DNAT 模式与独占 `:53` 模式

Chord 提供两种 DNS 接入方式，由 `chord.dns.access_mode` 控制：

| 维度 | DNAT 模式（默认） | 独占 `:53` 模式 |
| --- | --- | --- |
| 监听关系 | `dnsmasq` 继续监听 `:53`；Chord DNS Tap 监听 `:1053`，转发至核心 `:1054` | Chord 直接监听 `:53`；`dnsmasq` 退让到备用端口（默认 `:5354`） |
| 请求路径 | 客户端 -> `dnsmasq`（本地解析/DHCP 等）或经 nftables DNAT 定向到 Chord Tap -> 核心 | 客户端 -> Chord `:53` -> 核心 |
| 客户端源 IP | DNS Tap 透传并保留真实客户端源 IP，供日志/统计/设备识别使用 | 由 Chord 直接接收，天然保留源 IP |
| 兼容性 | 与 DHCP、DHCPv6、RA、本地域名解析共存，适合作为默认模式 | 所有 DNS 查询统一进入 Chord，需留意与其它占用 `:53` 的服务冲突 |
| 适用场景 | 绝大多数家庭/旁路由环境 | 希望减少转发层级、强制全部 DNS 经 Chord 处理的场景 |

对应配置项位于 `/etc/config/chord` 的 `dns` 节：`access_mode`、`tap_port`（默认 `1053`）、`core_dns_port`（默认 `1054`）、`dnsmasq_backup_port`（默认 `5354`）。

> 切换模式后请同步确认局域网 DHCP 下发的 DNS 地址、`dnsmasq` 端口以及防火墙规则。

## 双轴 DNS 与置顶覆写

### 双轴 DNS

Chord 将 DNS 明确拆分为两个轴：

- **直连轴**：本地域名、私有域名与直连规则的解析走直连上游。启用 `auto_isp_dns` 时，从 `/tmp/resolv.conf.d/resolv.conf.auto` 读取当前网络下发 DNS；若不可用则回退到公共 DoH。项目不硬编码任何地区运营商 DNS。
- **代理轴**：海外与代理域名的解析通过代理组 DoH 完成，避免 DNS 泄漏。`real_ip_proxy_mode` 支持：
  - `group_suffix`：在代理 DNS 上游后追加 `#<默认代理组>`，由核心指定出口解析。
  - `respect_rules`：启用 `respect-rules`，让 DNS 请求遵循分流规则选择出口。

DNS 模式支持 `fake-ip` 与 `real-ip` 两种：

- `fake-ip`：按顺序生成 Fake-IP 过滤规则，命中广告/拦截规则的域名使用 `real-ip` 落入 DNS 层拒绝策略，避免被分配 Fake-IP。
- `real-ip`（`redir-host`）：返回真实地址，由代理轴 DoH 与规则共同决定解析出口。

### Fake-IP 过滤顺序

在 `fake-ip` 模式下，`fake-ip-filter` 严格按以下优先级生成，确保覆写与拦截语义正确：

1. 用户 `Allow` 覆写：跳过广告拦截并遵循正常路由；直连/本地目标直接 `real-ip`，其余目标在广告规则集前写入 `fake-ip` 避免被广告集误锁为真实 IP。
2. 用户 `Direct` 覆写：`real-ip`。
3. 用户 `Proxy` 覆写：`fake-ip`，且位于 `geosite_cn` 之前，防止被国内直连规则截获。
4. 用户 `Block` 覆写与启用的广告规则集（`RULE-SET,<adblock>,real-ip`）：`real-ip`，使请求继续落入 `nameserver-policy` 的 `rcode://...` 响应，而不是分配 Fake-IP。
5. 私有/本地/NTP/STUN/直连规则与 `geosite_cn`：`real-ip`。
6. 兜底规则：`MATCH,fake-ip`。

### 置顶覆写（灵感来自 PassWall）

`chord-helper compile` 会在编译阶段读取 UCI 中的覆写项，并将其作为最高优先级注入到配置顶部（Fake-IP 与 Real-IP 模式均生效）：

- 覆写动作包括 `Direct`、`Proxy`、`Block`、`Allow`；其中 `Allow` 会同时豁免 DNS 层广告拦截（包含 `.mrs` 规则集）并放行至正常路由，与广告页的手动放行/拉黑清单共用同一份规则。
- `Proxy` 覆写若指定的代理组不存在，会回退到默认 `MATCH` 目标组，避免生成无效配置。
- 编译阶段会检测 `proxy-groups` 引用环，存在环路时直接报错并拒绝输出。
- 用户 Profile 以只读方式解析，编译结果单独写入暂存文件，不修改原始 YAML。
- 在 `nameserver-policy` 中，显式域名键优先于 `rule-set:` 键，用于实现 `Allow` 等例外策略。
- `dns.mode='passthrough'` 时跳过 DNS 自动改写，直接透传 Profile 的 DNS 部分，便于高级用户完全手写。

LuCI 中的“快速覆写”会在校验 `concord -t -c` 通过后原子替换运行时配置并发送 `SIGHUP`；失败则保持旧配置继续运行。

## 单核去广告与零 eMMC 磨损设计

### 单核去广告

广告拦截不依赖额外的去广告内核或独立进程，而是复用 `concord` 的 DNS 规则能力：

- 以 `.mrs` 规则集承载广告域名预设（默认启用 `anti_ad` 预设，编译期以隔离前缀 `chord_adblock_<preset>` 自动注册进 `rule-providers:`，避免与用户 Profile 中的同名规则集冲突），并支持 `adblock.custom_mrs` 添加自定义 HTTPS `.mrs` URL（走全局 GitHub 镜像站下载）或路由器本地 `.mrs` 路径。
- 编译时把启用的规则集合并进 `fake-ip-filter` 的 `RULE-SET,<adblock>,real-ip` 分支，使命中域名进入 `nameserver-policy` 的 `rcode` 拦截响应。
- 支持 `nxdomain` 等拦截动作、按需更新与可配置更新间隔；规则更新仅在显式触发或到达间隔时写入持久化目录。
- 拦截在 DNS 层完成，不增加数据面转发开销，也不额外占用常驻内存。
- 支持通过 `Allow` 覆写对单个域名豁免拦截。

### 零 eMMC 磨损设计

- **运行态全部在内存**：`concord` 主目录、生效配置、暂存配置、配置快照与日志环形缓冲均位于 `/tmp/chord`（tmpfs），不产生周期性闪存写入。
- **Profile 只读**：`/etc/chord/profiles/*.yaml` 只在用户显式上传、保存或更新订阅时变更，编译过程只读解析，绝不原地改写。
- **暂存校验 + 原子替换**：新配置先写入 `/tmp/chord/run/config.yaml.new`，通过 `concord -t -c` 校验（不传 `-d`）后原子 `mv` 到 `/tmp/chord/run/config.yaml`，再对进程发送 `SIGHUP`；非法配置不会破坏当前生效状态。
- **内存日志环**：DNS 采集使用固定容量环形缓冲（默认 `ring_capacity='2000'`），查询日志不落盘；仅在内存中提供过滤查询与统计聚合。
- **静态资源按需挂载**：Zashboard 资源由 `/usr/share/chord/ui` 或 `/etc/chord/ui` 以 `mount --bind` 方式映射到 tmpfs 主目录，避免 symlink 被核心拒绝，同时不反复复制大文件。
- **低频率持久化**：仅配置保存、订阅更新、规则集更新与 UI 安装等用户触发或低频任务会写入 `/etc/chord` 与 `/etc/config/chord`。

## 发展规划（Roadmap）

- [x] 单 `concord` 核心双栈透明代理（独立 TCP/UDP 转发模式）、双轴 DNS、单核 `.mrs` 去广告与实时 DNS Tap
- [x] Tailscale 用户态接入（`chord-tsnet` + `mesh.tailscale` 编译器注入 + `/etc/chord/tsnet` 持久化挂载 + LuCI 配置/交互登录/状态日志页）
- [x] LuCI 原生主题双语界面、全局 GitHub 镜像站、安全内核在线更新（HTTPS 白名单 + SHA-256 + tar 路径校验 + 自动同步 `libconcord_tsnet.so`）
- [x] 模块化扩展机制（`/etc/chord/overrides.d/` + `/etc/chord/nft.d/`）及首批官方插件：`chord-addon-xbox`、`chord-addon-cleanip`
- [ ] **内置 Clash / 订阅规则转换**：支持将常见机场/通用订阅按模板自动转换为适配 Concord 与双轴 DNS 的标准配置，免去外部转换服务依赖
- [ ] **更精细的本机分流规则**：支持按服务独立控制“仅绕过代理 / 仅绕过 DNS”
- [ ] **更多平台架构预编译**：逐步扩展 MIPS / ARMv7 等架构的 CI 矩阵与一键安装脚本
- [ ] **文档与故障排查手册**：补齐旁路由、高通 NSS 硬件加速、IPv6 与 WireGuard 组合部署指南

## 本地编译与开发指南

### 环境要求

- Rust 稳定版工具链（`rustup`）。
- musl 交叉链接器：`musl-tools`、`gcc-aarch64-linux-gnu`、`gcc-x86-64-linux-gnu`（Debian/Ubuntu 包名）。
- OpenWrt SDK（按目标版本下载 x86/64 SDK 或对应架构 SDK）。

### 编译 `chord-helper`

```sh
rustup target add aarch64-unknown-linux-musl x86_64-unknown-linux-musl

CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=aarch64-linux-gnu-gcc \
  cargo build --release --target aarch64-unknown-linux-musl \
  --manifest-path chord-helper/Cargo.toml

CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=x86_64-linux-gnu-gcc \
  cargo build --release --target x86_64-unknown-linux-musl \
  --manifest-path chord-helper/Cargo.toml

stat -c '%s' chord-helper/target/x86_64-unknown-linux-musl/release/chord-helper
```

发布配置已启用体积优化、LTO、单代码单元、strip 与 `panic = "abort"`。CI 会校验产物为静态链接且体积严格小于 3 MB（3145728 字节），超出即失败。

### 使用 OpenWrt SDK 编译五个包

将包目录与 `tools/` 复制到 SDK 根目录（`luci-app-chord` 同时产出 `luci-app-chord` 与 `luci-i18n-chord-zh-cn`），准备配置并逐个编译：

```sh
# 在 OpenWrt SDK 根目录执行；$SDK 为 SDK 路径环境变量
cp -a chord chord-tsnet chord-ui-zashboard luci-app-chord "$SDK/package/"
cp -a tools "$SDK/"

cd "$SDK"
./scripts/feeds update -a
./scripts/feeds install -a

for pkg in chord chord-tsnet chord-ui-zashboard luci-app-chord luci-i18n-chord-zh-cn; do
  echo "CONFIG_PACKAGE_${pkg}=y" >> .config
done
# OpenWrt 25.12 使用 apk 包管理器
# echo "CONFIG_USE_APK=y" >> .config

make defconfig
make -j"$(nproc)" package/chord/compile V=s
make -j"$(nproc)" package/chord-tsnet/compile V=s
make -j"$(nproc)" package/chord-ui-zashboard/compile V=s
make -j"$(nproc)" package/luci-app-chord/compile V=s
```

编译产物位于 SDK 的 `bin/packages/` 目录；OpenWrt 22.03/24.10 输出 `.ipk`，25.12 输出 `.apk`。

### 调试编译与校验接口

`chord-helper` 提供以下离线调试入口：

```sh
# 编译 Profile 并输出 JSON 摘要
chord-helper compile \
  --profile /etc/chord/profiles/default.yaml \
  --config-json /tmp/chord/run/uci-export.json \
  --output /tmp/chord/run/config.yaml.new \
  --resolv /tmp/resolv.conf.d/resolv.conf.auto

# 预览 DNS 规则（不写文件）
chord-helper preview-dns \
  --profile /etc/chord/profiles/default.yaml \
  --config-json /tmp/chord/run/uci-export.json

# 查看代理组与 MATCH 目标
chord-helper list-groups --profile /etc/chord/profiles/default.yaml

# 校验配置（不要为 -t 传入 -d）
concord -t -c /tmp/chord/run/config.yaml.new

# 启动核心
concord run -d /tmp/chord/home -c /tmp/chord/run/config.yaml
```

`chord-helper daemon` 还提供 DNS Tap 与本地只读 HTTP API：`/api/status`、`/api/logs`、`/api/stats`、`/api/devices`，供 LuCI 与本地排障使用。

## 持续集成与上游同步

仓库包含两条 GitHub Actions 工作流：

- `build-packages.yml`
  - 触发：`push` 到 `main` / `master`、版本标签 `v*`、Pull Request 以及手动触发。
  - `build-helper`：分别交叉编译 `chord-helper` 与 `chord-cleanip` 的 `aarch64-unknown-linux-musl` 与 `x86_64-unknown-linux-musl` 静态二进制，校验静态链接与体积 `< 3 MB`。
  - `build-packages`：自动解析 OpenWrt 22.03、24.10、25.12 的 SDK（覆盖 `x86/64` 与 `arm64`），注入 `chord-helper` 与 `chord-cleanip`，编译核心与插件全部 9 个包（含 3 个简体中文 `.lmo` 语言包），校验 `.ipk`（22.03/24.10）或 `.apk`（25.12）产物齐全。
  - `release`：推送 `v*` 标签时汇总全部构建产物与 `SHA256SUMS`，自动发布 GitHub Release。
- `sync-upstream.yml`
  - 定时（每日）或手动检查 `concord-net/concord` 与 `Zephyruso/zashboard` 的最新 Release。
  - 选择对应发布资产并流式计算 SHA-256（无匹配资产时回退到标签源码包）。
  - 更新 `chord/Makefile` 与 `chord-ui-zashboard/Makefile` 中的版本号与哈希变量，并通过 Pull Request 提交变更；版本无变化时不创建 PR。

## 致谢与开源灵感

Chord 的设计与实现深受以下优秀开源项目的启发与帮助，特此致谢：

- **[Concord](https://github.com/concord-net/concord)**：高性能 Rust 代理内核，是 Chord 单核架构的基石。
- **[Zashboard](https://github.com/Zephyruso/zashboard)**：现代、流畅的 Web 控制面板。
- **[PassWall](https://github.com/xiaorouji/openwrt-passwall)**：置顶域名覆写交互与分流体验的灵感来源。
- **[XboxDownload](https://github.com/skydevil88/XboxDownload)**：`chord-addon-xbox` 游戏 CDN 加速思路、测速方法与公开节点数据源的灵感来源。
- **[Nikki](https://github.com/nikkinikki-org/OpenWrt-nikki)**：OpenWrt LuCI 单页配置管理、TCP/UDP 拆分与本机服务排除交互设计的参考范本。

## 参与贡献与问题反馈

1. **抢先体验反馈**：遇到问题请优先在 [Issues](https://github.com/alexzhong233/openwrt-chord/issues) 提交，附上 OpenWrt 版本、路由器架构、`uci show chord`（注意脱敏订阅与密码）及 `logread | grep chord`。
2. 从 `main` 创建功能分支进行开发。
3. 修改 Rust 代码时请确保 `chord-helper` 与 `chord-cleanip` 通过全部 `cargo test` 且静态 musl 体积 `< 3 MB`。
4. 修改包定义、前端或脚本时，请确保 CI `lint-and-test` 与 `build-packages` 工作流全绿。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
