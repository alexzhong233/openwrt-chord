# SPDX-License-Identifier: MIT
#
# LuCI management interface and rpcd backend for Chord. Compatible with
# OpenWrt 22.03/24.10 (.ipk) and 25.12 (.apk); the package is architecture
# independent.

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-chord
PKG_VERSION:=0.0.2
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_MAINTAINER:=Chord Contributors

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-chord
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for Chord
  URL:=https://github.com/alexzhong233/openwrt-chord
  DEPENDS:=+luci-base +rpcd +uci +ucode +ucode-mod-fs +ucode-mod-uci +chord
  PKGARCH:=all
endef

define Package/luci-app-chord/description
  LuCI views, menu entries, ACLs and the luci.chord ubus/rpcd backend for
  managing the Chord transparent proxy and DNS stack.
endef

define Package/luci-i18n-chord-zh-cn
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=Translation for luci-app-chord - Chinese Simplified
  URL:=https://github.com/alexzhong233/openwrt-chord
  DEPENDS:=+luci-app-chord
  PKGARCH:=all
endef

define Package/luci-i18n-chord-zh-cn/description
  Simplified Chinese (zh-cn) LMO translation catalog for luci-app-chord.
endef

PO2LMO_PY:=$(firstword $(wildcard $(CURDIR)/../tools/po2lmo.py $(CURDIR)/../../tools/po2lmo.py))

define Build/Compile
	mkdir -p $(PKG_BUILD_DIR)
	if command -v po2lmo >/dev/null 2>&1; then \
		po2lmo ./po/zh_Hans/chord.po $(PKG_BUILD_DIR)/chord.zh-cn.lmo; \
	elif [ -f "$(PO2LMO_PY)" ]; then \
		python3 "$(PO2LMO_PY)" ./po/zh_Hans/chord.po $(PKG_BUILD_DIR)/chord.zh-cn.lmo; \
	else \
		echo "ERROR: neither po2lmo nor tools/po2lmo.py found" >&2; exit 1; \
	fi
endef

define Package/luci-app-chord/install
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./root/usr/libexec/rpcd/luci.chord $(1)/usr/libexec/rpcd/luci.chord

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-chord.json $(1)/usr/share/rpcd/acl.d/luci-app-chord.json

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-chord.json $(1)/usr/share/luci/menu.d/luci-app-chord.json

	$(INSTALL_DIR) $(1)/www/luci-static/resources/chord
	$(INSTALL_DATA) ./htdocs/luci-static/resources/chord/rpc.js $(1)/www/luci-static/resources/chord/rpc.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/chord/ui.js $(1)/www/luci-static/resources/chord/ui.js

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/chord
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/chord/*.js $(1)/www/luci-static/resources/view/chord/
endef

define Package/luci-i18n-chord-zh-cn/install
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/chord.zh-cn.lmo $(1)/usr/lib/lua/luci/i18n/chord.zh-cn.lmo
endef

$(eval $(call BuildPackage,luci-app-chord))
$(eval $(call BuildPackage,luci-i18n-chord-zh-cn))
