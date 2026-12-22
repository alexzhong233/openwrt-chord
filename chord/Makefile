# SPDX-License-Identifier: MIT
#
# Chord package for OpenWrt 22.03/24.10 (opkg, .ipk) and 25.12 (apk, .apk).
# Only the common package.mk / BuildPackage interface is used; there are no
# opkg-only package hooks, and files are installed with the standard helpers
# so the same Makefile builds an .ipk or an .apk depending on the tree.

include $(TOPDIR)/rules.mk

PKG_NAME:=chord
PKG_VERSION:=0.1.1.3
PKG_RELEASE:=2

# Derive the upstream release tag and asset version from PKG_VERSION so
# sync-upstream.yml can bump PKG_VERSION without leaving a stale tag behind.
# Accepts both 4-part dot builds (X.Y.Z.N -> vX.Y.Z%2BN) and plus builds
# (X.Y.Z+N -> vX.Y.Z%2BN), while asset names use dot-separated versions
# (concord-vX.Y.Z.N-<triple>.tar.gz).
CONCORD_ASSET_VER:=$(subst +,.,$(PKG_VERSION))
CONCORD_VER_PARTS:=$(subst ., ,$(CONCORD_ASSET_VER))
ifeq ($(words $(CONCORD_VER_PARTS)),4)
  CONCORD_VER_BASE:=$(word 1,$(CONCORD_VER_PARTS)).$(word 2,$(CONCORD_VER_PARTS)).$(word 3,$(CONCORD_VER_PARTS))
  CONCORD_VER_BUILD:=$(word 4,$(CONCORD_VER_PARTS))
  PKG_UPSTREAM_TAG:=v$(CONCORD_VER_BASE)%2B$(CONCORD_VER_BUILD)
else
  PKG_UPSTREAM_TAG:=v$(CONCORD_ASSET_VER)
endif

# The upstream release publishes prebuilt Linux musl archives for x86_64 and
# aarch64. File names use dot-separated build versions (v0.1.1+3 -> 0.1.1.3).
ifeq ($(ARCH),x86_64)
  CONCORD_RUST_TRIPLE:=x86_64-unknown-linux-musl
  CONCORD_SHA256:=1f85177be6808a7234d942f03fffb730a955ac2160d0ca9c3426abd50faae066
else ifneq ($(filter aarch64%,$(ARCH)),)
  CONCORD_RUST_TRIPLE:=aarch64-unknown-linux-musl
  CONCORD_SHA256:=b719544edbfd738bdb9582b32f2dc68800036606dc4ff15b57f9fc19280966a7
else
  CONCORD_RUST_TRIPLE:=$(ARCH)-unknown-linux-musl
  CONCORD_SHA256:=skip
endif

PKG_SOURCE:=concord-v$(CONCORD_ASSET_VER)-$(CONCORD_RUST_TRIPLE).tar.gz
PKG_SOURCE_URL:=https://github.com/concord-net/concord/releases/download/$(PKG_UPSTREAM_TAG)
PKG_HASH:=$(CONCORD_SHA256)
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)
PKG_LICENSE:=GPL-3.0-or-later
PKG_MAINTAINER:=Chord Contributors
RSTRIP:=:

include $(INCLUDE_DIR)/package.mk

# chord-helper is the small Rust YAML compiler / DNS tap daemon from this
# repository. It can be supplied via CHORD_HELPER_BIN (host staging binary) or
# built ahead of time into chord-helper/target/release/chord-helper.
CHORD_HELPER_SRC:=$(abspath $(CURDIR)/../chord-helper)
CHORD_HELPER_BIN?=$(STAGING_DIR_HOST)/bin/chord-helper
CHORD_HELPER_PREBUILT:=$(firstword $(wildcard \
	$(CHORD_HELPER_SRC)/target/release/chord-helper \
	$(CHORD_HELPER_SRC)/chord-helper \
	$(CHORD_HELPER_SRC)/bin/chord-helper))

define Package/chord
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Concord proxy core for OpenWrt Chord
  URL:=https://github.com/concord-net/concord
  DEPENDS:=+libstdcpp +ucode +ucode-mod-fs +ucode-mod-uci +nftables +kmod-nft-nat +kmod-nft-fib +kmod-nft-socket +kmod-nft-tproxy +ca-bundle
endef

define Package/chord/description
  Concord is the Clash-compatible proxy core used by Chord, together with the
  chord-helper config compiler and transparent DNS tap daemon, ucode firewall
  and DNS helpers, and the procd service script.
endef

define Package/chord/conffiles
/etc/config/chord
endef

define Build/Prepare
	rm -rf $(PKG_BUILD_DIR)
	mkdir -p $(PKG_BUILD_DIR)
	tar -xzf $(DL_DIR)/$(PKG_SOURCE) -C $(PKG_BUILD_DIR)
	[ -f "$(PKG_BUILD_DIR)/concord" ] || mv -f "$(PKG_BUILD_DIR)"/concord-v* "$(PKG_BUILD_DIR)/concord"
	chmod 0755 "$(PKG_BUILD_DIR)/concord"
endef

define Build/Compile
	@if [ -f "$(CHORD_HELPER_BIN)" ]; then \
		install -m0755 "$(CHORD_HELPER_BIN)" "$(PKG_BUILD_DIR)/chord-helper"; \
	elif [ -n "$(CHORD_HELPER_PREBUILT)" ] && [ -f "$(CHORD_HELPER_PREBUILT)" ]; then \
		install -m0755 "$(CHORD_HELPER_PREBUILT)" "$(PKG_BUILD_DIR)/chord-helper"; \
	else \
		echo "ERROR: chord-helper binary not found. Build $(CHORD_HELPER_SRC) for $(CONCORD_RUST_TRIPLE) and place it at $(CHORD_HELPER_BIN) or CHORD_HELPER_SRC/target/release/chord-helper." >&2; \
		exit 1; \
	fi
endef

define Package/chord/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/concord $(1)/usr/bin/concord
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/chord-helper $(1)/usr/bin/chord-helper
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/chord.config $(1)/etc/config/chord
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/chord.init $(1)/etc/init.d/chord
	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_BIN) ./files/chord.hotplug $(1)/etc/hotplug.d/iface/95-chord
	$(INSTALL_DIR) $(1)/usr/lib/chord
	$(INSTALL_DATA) ./files/lib/firewall.uc $(1)/usr/lib/chord/firewall.uc
	$(INSTALL_DATA) ./files/lib/dns_mode.uc $(1)/usr/lib/chord/dns_mode.uc
	$(INSTALL_DATA) ./files/lib/geo.uc $(1)/usr/lib/chord/geo.uc
	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/chord.keep $(1)/lib/upgrade/keep.d/chord
	$(INSTALL_DIR) $(1)/etc/chord/profiles
	$(INSTALL_DIR) $(1)/etc/chord/geodata
	$(INSTALL_DIR) $(1)/etc/chord/ruleset
	$(INSTALL_DIR) $(1)/etc/chord/ui
endef

$(eval $(call BuildPackage,chord))
