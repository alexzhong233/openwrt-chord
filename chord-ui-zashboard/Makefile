# SPDX-License-Identifier: MIT
#
# Prepackaged zashboard static UI for Chord. Compatible with OpenWrt
# 22.03/24.10 (.ipk) and 25.12 (.apk); architecture independent.

include $(TOPDIR)/rules.mk

PKG_NAME:=chord-ui-zashboard
PKG_VERSION:=3.30.0
PKG_RELEASE:=1
PKG_SOURCE:=dist.zip
PKG_SOURCE_URL:=https://github.com/Zephyruso/zashboard/releases/download/v$(PKG_VERSION)
PKG_HASH:=1f91c014e61e768240a86ad0a9bd565b247ec5a0e26b125fb5d19076682905b7
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)
PKG_LICENSE:=MIT
PKG_MAINTAINER:=Chord Contributors

include $(INCLUDE_DIR)/package.mk

define Package/chord-ui-zashboard
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Prepackaged zashboard UI for Chord
  URL:=https://github.com/Zephyruso/zashboard
  PKGARCH:=all
endef

define Package/chord-ui-zashboard/description
  Static zashboard dashboard assets installed to /usr/share/chord/ui, which
  chord.init bind-mounts onto /tmp/chord/home/ui when the service starts.
endef

define Build/Prepare
	rm -rf $(PKG_BUILD_DIR)
	mkdir -p $(PKG_BUILD_DIR)/ui-src
	if [ -x "$(STAGING_DIR_HOST)/bin/unzip" ]; then \
		$(STAGING_DIR_HOST)/bin/unzip -q $(DL_DIR)/$(PKG_SOURCE) -d $(PKG_BUILD_DIR)/ui-src; \
	else \
		unzip -q $(DL_DIR)/$(PKG_SOURCE) -d $(PKG_BUILD_DIR)/ui-src; \
	fi
	if [ ! -f "$(PKG_BUILD_DIR)/ui-src/index.html" ] && [ -f "$(PKG_BUILD_DIR)/ui-src/dist/index.html" ]; then \
		mv $(PKG_BUILD_DIR)/ui-src/dist $(PKG_BUILD_DIR)/ui-final && rm -rf $(PKG_BUILD_DIR)/ui-src && mv $(PKG_BUILD_DIR)/ui-final $(PKG_BUILD_DIR)/ui-src; \
	fi
endef

define Build/Compile
endef

define Package/chord-ui-zashboard/install
	$(INSTALL_DIR) $(1)/usr/share/chord/ui
	$(CP) $(PKG_BUILD_DIR)/ui-src/. $(1)/usr/share/chord/ui/
endef

$(eval $(call BuildPackage,chord-ui-zashboard))
