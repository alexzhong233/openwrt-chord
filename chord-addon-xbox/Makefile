# SPDX-License-Identifier: MIT
#
# Game CDN Accelerator addon package for Chord. Installs UCI config, init
# script, CDN catalog, rpcd backend, menu/ACL entries and the LuCI view.

include $(TOPDIR)/rules.mk

PKG_NAME:=chord-addon-xbox
PKG_VERSION:=0.0.1
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_MAINTAINER:=Chord Contributors

include $(INCLUDE_DIR)/package.mk

define Package/chord-addon-xbox
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=Game CDN Accelerator Addon for Chord
  URL:=https://github.com/alexzhong233/openwrt-chord
  DEPENDS:=+chord +luci-app-chord
  PKGARCH:=all
endef

define Package/chord-addon-xbox/description
  Game CDN accelerator addon for Chord. Provides a public game CDN domain
  catalog, global override drop-in or client-scoped dnsmasq/nftables mode,
  CDN latency testing and LuCI management pages.
endef

define Package/chord-addon-xbox/conffiles
/etc/config/chord_xbox
endef

define Package/luci-i18n-chord-xbox-zh-cn
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=Translation for chord-addon-xbox - Chinese Simplified
  URL:=https://github.com/alexzhong233/openwrt-chord
  DEPENDS:=+chord-addon-xbox
  PKGARCH:=all
endef

define Package/luci-i18n-chord-xbox-zh-cn/description
  Simplified Chinese (zh-cn) LMO translation catalog for chord-addon-xbox.
endef

PO2LMO_PY:=$(firstword $(wildcard $(TOPDIR)/tools/po2lmo.py $(CURDIR)/../tools/po2lmo.py $(CURDIR)/../../tools/po2lmo.py))

define Build/Compile
	mkdir -p $(PKG_BUILD_DIR)
	if command -v po2lmo >/dev/null 2>&1; then \
		po2lmo ./po/zh_Hans/chord-xbox.po $(PKG_BUILD_DIR)/chord-xbox.zh-cn.lmo; \
	elif [ -f "$(PO2LMO_PY)" ]; then \
		python3 "$(PO2LMO_PY)" ./po/zh_Hans/chord-xbox.po $(PKG_BUILD_DIR)/chord-xbox.zh-cn.lmo; \
	else \
		echo "ERROR: neither po2lmo nor tools/po2lmo.py found" >&2; exit 1; \
	fi
endef

define Package/chord-addon-xbox/install
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/chord_xbox.config $(1)/etc/config/chord_xbox

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/chord-xbox.init $(1)/etc/init.d/chord-xbox

	$(INSTALL_DIR) $(1)/usr/share/chord-xbox
	$(INSTALL_DATA) ./files/cdn-hosts.tsv $(1)/usr/share/chord-xbox/cdn-hosts.tsv
	$(INSTALL_DATA) ./files/domains.tsv $(1)/usr/share/chord-xbox/domains.tsv
	$(INSTALL_DATA) ./files/default-candidates.tsv $(1)/usr/share/chord-xbox/default-candidates.tsv
	$(INSTALL_DATA) ./files/common.sh $(1)/usr/share/chord-xbox/common.sh

	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./root/usr/libexec/rpcd/luci.chord.xbox $(1)/usr/libexec/rpcd/luci.chord.xbox

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-chord-xbox.json $(1)/usr/share/rpcd/acl.d/luci-app-chord-xbox.json

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-chord-xbox.json $(1)/usr/share/luci/menu.d/luci-app-chord-xbox.json

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/chord
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/chord/xbox.js $(1)/www/luci-static/resources/view/chord/xbox.js
endef

define Package/luci-i18n-chord-xbox-zh-cn/install
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/chord-xbox.zh-cn.lmo $(1)/usr/lib/lua/luci/i18n/chord-xbox.zh-cn.lmo
endef

$(eval $(call BuildPackage,chord-addon-xbox))
$(eval $(call BuildPackage,luci-i18n-chord-xbox-zh-cn))
