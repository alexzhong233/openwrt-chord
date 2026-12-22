# SPDX-License-Identifier: MIT
#
# OpenWrt package for chord-addon-cleanip: node purity auditor and aggregated
# analytics recorder. Installs a prebuilt static-musl Rust binary and the
# matching LuCI view, rpcd backend and zh-cn translation catalog.

include $(TOPDIR)/rules.mk

PKG_NAME:=chord-addon-cleanip
PKG_VERSION:=0.0.2
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_MAINTAINER:=Chord Contributors

CHORD_CLEANIP_SRC:=$(abspath $(CURDIR)/../chord-cleanip)
CHORD_CLEANIP_BIN?=$(STAGING_DIR_HOST)/bin/chord-cleanip
CHORD_CLEANIP_PREBUILT:=$(firstword $(wildcard \
	$(CHORD_CLEANIP_SRC)/target/release/chord-cleanip \
	$(CHORD_CLEANIP_SRC)/chord-cleanip \
	$(CHORD_CLEANIP_SRC)/bin/chord-cleanip))

PO2LMO_PY:=$(firstword $(wildcard $(TOPDIR)/tools/po2lmo.py $(CURDIR)/../tools/po2lmo.py $(CURDIR)/../../tools/po2lmo.py))

RSTRIP:=:

include $(INCLUDE_DIR)/package.mk

define Package/chord-addon-cleanip
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Chord Clean IP Auditor and Aggregated Analytics
  URL:=https://github.com/concord-net/concord
  DEPENDS:=+chord +luci-app-chord +curl
endef

define Package/chord-addon-cleanip/description
  Independent Chord addon providing an isolated node purity auditor (exit IP,
  GeoIP/ASN, IP type and purity grading) and a tmpfs-first aggregated
  analytics recorder for rule hits, DNS domains and dial errors.
endef

define Package/chord-addon-cleanip/conffiles
/etc/config/chord_cleanip
endef

define Package/luci-i18n-chord-cleanip-zh-cn
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=Translation for chord-addon-cleanip - Chinese Simplified
  URL:=https://github.com/concord-net/concord
  DEPENDS:=+chord-addon-cleanip
  PKGARCH:=all
endef

define Package/luci-i18n-chord-cleanip-zh-cn/description
  Simplified Chinese (zh-cn) LMO translation catalog for chord-addon-cleanip.
endef

define Build/Compile
	mkdir -p $(PKG_BUILD_DIR)
	if [ -f "$(CHORD_CLEANIP_BIN)" ]; then \
		install -m0755 "$(CHORD_CLEANIP_BIN)" "$(PKG_BUILD_DIR)/chord-cleanip"; \
	elif [ -n "$(CHORD_CLEANIP_PREBUILT)" ] && [ -f "$(CHORD_CLEANIP_PREBUILT)" ]; then \
		install -m0755 "$(CHORD_CLEANIP_PREBUILT)" "$(PKG_BUILD_DIR)/chord-cleanip"; \
	else \
		echo "ERROR: chord-cleanip binary not found. Build $(CHORD_CLEANIP_SRC) for the target musl triple and place it at $(CHORD_CLEANIP_BIN) or $(CHORD_CLEANIP_SRC)/target/release/chord-cleanip." >&2; \
		exit 1; \
	fi
	if command -v po2lmo >/dev/null 2>&1; then \
		po2lmo ./po/zh_Hans/chord-cleanip.po $(PKG_BUILD_DIR)/chord-cleanip.zh-cn.lmo; \
	elif [ -f "$(PO2LMO_PY)" ]; then \
		python3 "$(PO2LMO_PY)" ./po/zh_Hans/chord-cleanip.po $(PKG_BUILD_DIR)/chord-cleanip.zh-cn.lmo; \
	else \
		echo "ERROR: neither po2lmo nor tools/po2lmo.py found" >&2; exit 1; \
	fi
endef

define Package/chord-addon-cleanip/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/chord-cleanip $(1)/usr/bin/chord-cleanip

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/chord_cleanip.config $(1)/etc/config/chord_cleanip

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/chord-cleanip.init $(1)/etc/init.d/chord-cleanip

	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./root/usr/libexec/rpcd/luci.chord.cleanip $(1)/usr/libexec/rpcd/luci.chord.cleanip

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-chord-cleanip.json $(1)/usr/share/luci/menu.d/luci-app-chord-cleanip.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-chord-cleanip.json $(1)/usr/share/rpcd/acl.d/luci-app-chord-cleanip.json

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/chord
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/chord/cleanip.js $(1)/www/luci-static/resources/view/chord/cleanip.js

	$(INSTALL_DIR) $(1)/etc/chord/cleanip
	$(INSTALL_DIR) $(1)/etc/chord/proxy_provider
endef

define Package/luci-i18n-chord-cleanip-zh-cn/install
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/chord-cleanip.zh-cn.lmo $(1)/usr/lib/lua/luci/i18n/chord-cleanip.zh-cn.lmo
endef

$(eval $(call BuildPackage,chord-addon-cleanip))
$(eval $(call BuildPackage,luci-i18n-chord-cleanip-zh-cn))
