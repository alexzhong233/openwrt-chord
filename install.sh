#!/bin/sh
# SPDX-License-Identifier: MIT
#
# One-click installer for OpenWrt Chord (https://github.com/alexzhong233/openwrt-chord).
# Auto-detects OpenWrt release series, CPU architecture, and apk/opkg package manager,
# verifies SHA-256 checksums, and installs Chord core, LuCI UI, and optional addons.
#
# Examples:
#   curl -fsSL https://raw.githubusercontent.com/alexzhong233/openwrt-chord/main/install.sh | sh
#   curl -fsSL https://ghfast.top/https://raw.githubusercontent.com/alexzhong233/openwrt-chord/main/install.sh | MIRROR=https://ghfast.top/ sh
#   sh install.sh --minimal
#   sh install.sh --no-tsnet --no-cleanip --version v0.0.1

set -eu

REPO="alexzhong233/openwrt-chord"
VERSION="${CHORD_VERSION:-latest}"
MIRROR="${MIRROR:-${GITHUB_MIRROR:-}}"
RELEASE_OVERRIDE="${CHORD_RELEASE:-}"
ARCH_OVERRIDE="${CHORD_ARCH:-}"
CORE_MODE="${CHORD_CORE:-auto}"
INSTALL_TSNET=1
INSTALL_XBOX=1
INSTALL_CLEANIP=1
INSTALL_UI=1
INSTALL_ZH=1
DRY_RUN=0
SKIP_SHA256=0

say() {
	printf '[chord-install] %s\n' "$*"
}

warn() {
	printf '[chord-install] WARN: %s\n' "$*" >&2
}

die() {
	printf '[chord-install] ERROR: %s\n' "$*" >&2
	exit 1
}

usage() {
	cat <<'EOF'
Usage: sh install.sh [OPTIONS]

Options:
  --version <tag>       Release tag to install (default: latest, e.g. v0.0.1)
  --mirror <https://..> GitHub mirror prefix or template containing {url}
  --release <series>    Override OpenWrt series: 22.03 | 24.10 | 25.12
  --arch <arch>         Override arch: x86_64 | aarch64_generic | aarch64_cortex-a53 | aarch64_cortex-a72
  --core <mode>         Core mode: auto | concord | mihomo (default: auto; skips concord if /usr/bin/mihomo exists)
  --minimal             Install core + LuCI + zh-cn + Zashboard only (skip tsnet/xbox/cleanip)
  --no-tsnet            Skip optional chord-tsnet (Tailscale userspace library)
  --no-xbox             Skip optional chord-addon-xbox (Game CDN Accelerator)
  --no-cleanip          Skip optional chord-addon-cleanip (CleanIP Audit & Analytics)
  --no-ui               Skip prepackaged chord-ui-zashboard
  --no-zh               Skip Simplified Chinese LuCI language packs
  --dry-run             Detect target and resolve URL without downloading or installing
  --skip-sha256         Skip SHA-256 checksum verification (insecure; not recommended)
  -h, --help            Show this help message

Environment variables:
  MIRROR / GITHUB_MIRROR   Same as --mirror
  CHORD_VERSION            Same as --version
  CHORD_CORE               Same as --core
EOF
}

while [ "$#" -gt 0 ]; do
	case "$1" in
		--version)
			[ "$#" -ge 2 ] || die "--version requires a value"
			VERSION="$2"; shift 2 ;;
		--mirror)
			[ "$#" -ge 2 ] || die "--mirror requires a value"
			MIRROR="$2"; shift 2 ;;
		--release)
			[ "$#" -ge 2 ] || die "--release requires a value"
			RELEASE_OVERRIDE="$2"; shift 2 ;;
		--arch)
			[ "$#" -ge 2 ] || die "--arch requires a value"
			ARCH_OVERRIDE="$2"; shift 2 ;;
		--core)
			[ "$#" -ge 2 ] || die "--core requires a value"
			case "$2" in
				auto|concord|mihomo) CORE_MODE="$2" ;;
				*) die "Invalid --core value '$2' (expected auto|concord|mihomo)" ;;
			esac
			shift 2 ;;
		--minimal)
			INSTALL_TSNET=0; INSTALL_XBOX=0; INSTALL_CLEANIP=0; shift ;;
		--no-tsnet)
			INSTALL_TSNET=0; shift ;;
		--no-xbox)
			INSTALL_XBOX=0; shift ;;
		--no-cleanip)
			INSTALL_CLEANIP=0; shift ;;
		--no-ui)
			INSTALL_UI=0; shift ;;
		--no-zh)
			INSTALL_ZH=0; shift ;;
		--dry-run)
			DRY_RUN=1; shift ;;
		--skip-sha256)
			SKIP_SHA256=1; shift ;;
		-h|--help)
			usage; exit 0 ;;
		*)
			die "Unknown option: $1 (use --help)" ;;
	esac
done

apply_mirror() {
	url="$1"
	if [ -z "$MIRROR" ]; then
		printf '%s' "$url"
		return 0
	fi
	case "$MIRROR" in
		https://*) ;;
		*) die "Mirror must start with https:// (got: $MIRROR)" ;;
	esac
	case "$MIRROR" in
		*"{url}"*)
			printf '%s' "$MIRROR" | awk -v u="$url" '{
				p = index($0, "{url}")
				printf "%s%s%s", substr($0, 1, p - 1), u, substr($0, p + 5)
			}'
			;;
		*)
			base=$(printf '%s' "$MIRROR" | sed 's:/*$::')
			printf '%s/%s' "$base" "$url"
			;;
	esac
}

fetch_to_file() {
	url="$1"
	dest="$2"
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 180 -o "$dest" "$url"
	elif command -v uclient-fetch >/dev/null 2>&1; then
		uclient-fetch -q -T 60 -O "$dest" "$url"
	elif command -v wget >/dev/null 2>&1; then
		wget -q -T 60 -O "$dest" "$url"
	else
		die "No downloader found (need curl, uclient-fetch, or wget)"
	fi
}

fetch_stdout() {
	url="$1"
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 30 "$url"
	elif command -v uclient-fetch >/dev/null 2>&1; then
		uclient-fetch -q -T 30 -O - "$url"
	elif command -v wget >/dev/null 2>&1; then
		wget -q -T 30 -O - "$url"
	else
		die "No downloader found (need curl, uclient-fetch, or wget)"
	fi
}

resolve_latest_tag() {
	api_url="https://api.github.com/repos/${REPO}/releases/latest"
	tag=""

	# Try GitHub API first (fast when direct access works).
	if [ -z "$MIRROR" ]; then
		body=$(fetch_stdout "$api_url" 2>/dev/null || true)
		tag=$(printf '%s' "$body" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
	fi

	# Fallback: follow /releases/latest redirect (works through GitHub mirrors too).
	if [ -z "$tag" ] && command -v curl >/dev/null 2>&1; then
		probe_url=$(apply_mirror "https://github.com/${REPO}/releases/latest")
		eff=$(curl -fsSLI --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 25 -o /dev/null -w '%{url_effective}' "$probe_url" 2>/dev/null || true)
		tag=$(printf '%s' "$eff" | sed -n 's|.*/releases/tag/\([^/?#]*\).*|\1|p' | head -n 1)
	fi

	# Second fallback: try GitHub API even when MIRROR was set.
	if [ -z "$tag" ]; then
		body=$(fetch_stdout "$api_url" 2>/dev/null || true)
		tag=$(printf '%s' "$body" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
	fi

	[ -n "$tag" ] || die "Unable to resolve latest release tag; retry with --version v0.0.1 or --mirror https://ghfast.top/"
	printf '%s' "$tag"
}

detect_pkg_mgr() {
	if command -v apk >/dev/null 2>&1; then
		PKG_MGR="apk"
		PKG_EXT="apk"
	elif command -v opkg >/dev/null 2>&1; then
		PKG_MGR="opkg"
		PKG_EXT="ipk"
	else
		die "Neither apk nor opkg found; this script is for OpenWrt routers."
	fi
}

detect_release_series() {
	if [ -n "$RELEASE_OVERRIDE" ]; then
		SERIES="$RELEASE_OVERRIDE"
		return 0
	fi
	raw=""
	if [ -r /etc/openwrt_release ]; then
		raw=$(sed -n "s/^DISTRIB_RELEASE=['\"]\?\([^'\"]*\)['\"]\?/\1/p" /etc/openwrt_release | head -n 1)
	fi
	if [ -z "$raw" ] && [ -r /etc/os-release ]; then
		raw=$(sed -n "s/^VERSION_ID=['\"]\?\([^'\"]*\)['\"]\?/\1/p" /etc/os-release | head -n 1)
	fi
	if [ "$PKG_MGR" = "apk" ]; then
		SERIES="25.12"
		return 0
	fi
	case "$raw" in
		22.*) SERIES="22.03" ;;
		23.*|24.*) SERIES="24.10" ;;
		25.*) SERIES="25.12" ;;
		*)
			SERIES="24.10"
			warn "Unrecognized OpenWrt release '${raw:-unknown}' with opkg; defaulting to 24.10 (override with --release)"
			;;
	esac
}

detect_arch() {
	if [ -n "$ARCH_OVERRIDE" ]; then
		ARCH_LABEL="$ARCH_OVERRIDE"
		return 0
	fi
	raw_arch=""
	if [ -r /etc/openwrt_release ]; then
		raw_arch=$(sed -n "s/^DISTRIB_ARCH=['\"]\?\([^'\"]*\)['\"]\?/\1/p" /etc/openwrt_release | head -n 1)
	fi
	if [ -z "$raw_arch" ] && [ "$PKG_MGR" = "apk" ] && [ -r /etc/apk/arch ]; then
		raw_arch=$(awk 'NF { print $1; exit }' /etc/apk/arch 2>/dev/null || true)
	fi
	if [ -z "$raw_arch" ] && [ "$PKG_MGR" = "opkg" ]; then
		raw_arch=$(opkg print-architecture 2>/dev/null | awk '$1 == "arch" && $2 != "all" && $2 != "noarch" { print $3, $2 }' | sort -rn | head -n 1 | awk '{ print $2 }')
	fi
	if [ -z "$raw_arch" ] && [ "$PKG_MGR" = "apk" ]; then
		raw_arch=$(apk --print-arch 2>/dev/null | head -n 1 || true)
	fi
	[ -n "$raw_arch" ] || raw_arch=$(uname -m 2>/dev/null || true)

	case "$raw_arch" in
		x86_64|amd64)
			ARCH_LABEL="x86_64" ;;
		aarch64_cortex-a53)
			ARCH_LABEL="aarch64_cortex-a53" ;;
		aarch64_cortex-a72)
			if [ "$SERIES" = "22.03" ]; then
				ARCH_LABEL="aarch64_generic"
			else
				ARCH_LABEL="aarch64_cortex-a72"
			fi
			;;
		aarch64_generic|aarch64|arm64|aarch64_*)
			ARCH_LABEL="aarch64_generic"
			if [ "$raw_arch" != "aarch64_generic" ]; then
				say "Mapping architecture '${raw_arch}' -> '${ARCH_LABEL}'"
			fi
			;;
		*)
			die "Unsupported CPU architecture '${raw_arch}'. Prebuilt bundles support: x86_64, aarch64_generic, aarch64_cortex-a53, aarch64_cortex-a72."
			;;
	esac
}

[ "$(id -u)" -eq 0 ] || [ "$DRY_RUN" -eq 1 ] || die "Please run as root on OpenWrt."

detect_pkg_mgr
detect_release_series
detect_arch

SKIP_CONCORD=0
RESOLVED_CORE="$CORE_MODE"
if [ "$CORE_MODE" = "auto" ]; then
	if [ -x /usr/bin/mihomo ]; then
		RESOLVED_CORE="mihomo"
		SKIP_CONCORD=1
	else
		RESOLVED_CORE="concord"
	fi
elif [ "$CORE_MODE" = "mihomo" ] && [ -x /usr/bin/mihomo ]; then
	SKIP_CONCORD=1
fi

if [ "$VERSION" = "latest" ]; then
	say "Resolving latest release from ${REPO}..."
	TAG=$(resolve_latest_tag)
else
	TAG="$VERSION"
fi

BUNDLE="chord-openwrt-${SERIES}-${ARCH_LABEL}-${PKG_EXT}.tar.gz"
RAW_BASE="https://github.com/${REPO}/releases/download/${TAG}"
BUNDLE_URL=$(apply_mirror "${RAW_BASE}/${BUNDLE}")
SUMS_URL=$(apply_mirror "${RAW_BASE}/SHA256SUMS")

say "Target: OpenWrt ${SERIES} | Arch: ${ARCH_LABEL} | PkgMgr: ${PKG_MGR} (.${PKG_EXT})"
say "Release: ${TAG} | Bundle: ${BUNDLE}"
say "URL: ${BUNDLE_URL}"
say "Core: ${RESOLVED_CORE} (mode=${CORE_MODE}, skip_concord=${SKIP_CONCORD})"
say "Options: ui=${INSTALL_UI} zh=${INSTALL_ZH} tsnet=${INSTALL_TSNET} xbox=${INSTALL_XBOX} cleanip=${INSTALL_CLEANIP}"
if [ "$SKIP_CONCORD" -eq 1 ]; then
	say "Detected existing /usr/bin/mihomo; will skip installing concord binary package if separate."
fi

if [ "$DRY_RUN" -eq 1 ]; then
	say "Dry run complete (no files downloaded or modified)."
	exit 0
fi

WORK="/tmp/chord-install.$$"
cleanup() {
	rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

mkdir -p "$WORK/pkgs"

say "Downloading ${BUNDLE}..."
fetch_to_file "$BUNDLE_URL" "$WORK/$BUNDLE" || die "Download failed: ${BUNDLE_URL}"

if [ "$SKIP_SHA256" -eq 0 ]; then
	command -v sha256sum >/dev/null 2>&1 || die "sha256sum is required for checksum verification (pass --skip-sha256 to bypass)"
	say "Verifying SHA-256 checksum..."
	fetch_to_file "$SUMS_URL" "$WORK/SHA256SUMS" || die "Could not download SHA256SUMS from ${SUMS_URL} (pass --skip-sha256 to bypass)"
	expected=$(awk -v f="$BUNDLE" '$2 == f || $2 == ("*" f) { print $1; exit }' "$WORK/SHA256SUMS")
	actual=$(sha256sum "$WORK/$BUNDLE" | awk '{ print $1 }')
	[ -n "$expected" ] || die "Bundle '${BUNDLE}' not found in SHA256SUMS"
	[ "$expected" = "$actual" ] || die "SHA-256 mismatch! expected=${expected} actual=${actual}"
	say "SHA-256 verified (${actual})."
else
	warn "Skipping SHA-256 checksum verification (--skip-sha256)."
fi

say "Extracting packages..."
tar -xzf "$WORK/$BUNDLE" -C "$WORK/pkgs"

# Remove unselected optional packages before installing.
if [ "$INSTALL_UI" -eq 0 ]; then
	rm -f "$WORK/pkgs"/chord-ui-zashboard*."$PKG_EXT"
fi
if [ "$INSTALL_ZH" -eq 0 ]; then
	rm -f "$WORK/pkgs"/luci-i18n-chord*."$PKG_EXT"
fi
if [ "$INSTALL_TSNET" -eq 0 ]; then
	rm -f "$WORK/pkgs"/chord-tsnet*."$PKG_EXT"
fi
if [ "$INSTALL_XBOX" -eq 0 ]; then
	rm -f "$WORK/pkgs"/chord-addon-xbox*."$PKG_EXT" "$WORK/pkgs"/luci-i18n-chord-xbox*."$PKG_EXT"
fi
if [ "$INSTALL_CLEANIP" -eq 0 ]; then
	rm -f "$WORK/pkgs"/chord-addon-cleanip*."$PKG_EXT" "$WORK/pkgs"/luci-i18n-chord-cleanip*."$PKG_EXT"
fi

say "Packages to install:"
for f in "$WORK/pkgs"/*."$PKG_EXT"; do
	[ -f "$f" ] || continue
	printf '  - %s\n' "$(basename "$f")"
done

if [ "$PKG_MGR" = "apk" ]; then
	say "Installing packages via apk..."
	apk add --allow-untrusted "$WORK/pkgs"/*."$PKG_EXT"
else
	say "Updating opkg index and installing packages..."
	opkg update >/dev/null 2>&1 || warn "opkg update failed; continuing with local packages"
	opkg install "$WORK/pkgs"/*."$PKG_EXT"
fi

# Refresh LuCI menu cache and rpcd so newly installed pages appear immediately.
rm -rf /tmp/luci-indexcache /tmp/luci-modulecache 2>/dev/null || true
[ -x /etc/init.d/rpcd ] && /etc/init.d/rpcd restart >/dev/null 2>&1 || true

if [ "$RESOLVED_CORE" = "mihomo" ] && command -v uci >/dev/null 2>&1; then
	uci set chord.global.core='mihomo' 2>/dev/null || true
	uci commit chord 2>/dev/null || true
	if [ ! -x /usr/bin/mihomo ]; then
		warn "global.core set to 'mihomo', but /usr/bin/mihomo is not yet installed. Place your mihomo binary at /usr/bin/mihomo before starting Chord."
	else
		say "Configured chord.global.core='mihomo' using existing /usr/bin/mihomo."
	fi
fi

say "Installation complete!"
cat <<'EOF'

Next steps:
  1. Open LuCI -> Services -> Chord (服务 -> Chord)
  2. Import your YAML subscription or profile in "Profiles" (配置文件)
  3. Enable Chord in "Overview" (概览) and click "Save & Apply"
     (or run via CLI:
        /etc/init.d/chord enable
        uci set chord.global.enabled='1' && uci commit chord
        /etc/init.d/chord restart)
EOF
