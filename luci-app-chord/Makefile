# SPDX-License-Identifier: MIT
#
# LuCI management interface and rpcd backend for Chord. Compatible with
# OpenWrt 22.03/24.10 (.ipk) and 25.12 (.apk); the package is architecture
# independent.

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-chord
PKG_VERSION:=0.1.1.3
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_MAINTAINER:=Chord Contributors

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-chord
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for Chord
  URL:=https://github.com/concord-net/concord
  DEPENDS:=+luci-base +rpcd +uci +ucode +ucode-mod-fs +ucode-mod-uci +chord
  PKGARCH:=all
endef

define Package/luci-app-chord/description
  LuCI views, menu entries, ACLs and the luci.chord ubus/rpcd backend for
  managing the Chord transparent proxy and DNS stack.
endef

define Build/Compile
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

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/chord
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/chord/*.js $(1)/www/luci-static/resources/view/chord/
endef

$(eval $(call BuildPackage,luci-app-chord))
