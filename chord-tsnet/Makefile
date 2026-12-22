# SPDX-License-Identifier: MIT
#
# Optional Tailscale/tsnet shared library for the Concord core shipped by the
# chord package. OpenWrt 22.03/24.10 produce .ipk and 25.12 produces .apk from
# this same Makefile through package.mk.

include $(TOPDIR)/rules.mk

PKG_NAME:=chord-tsnet
PKG_VERSION:=0.1.1.3
PKG_RELEASE:=1

CONCORD_ASSET_VER:=$(subst +,.,$(PKG_VERSION))
CONCORD_VER_PARTS:=$(subst ., ,$(CONCORD_ASSET_VER))
ifeq ($(words $(CONCORD_VER_PARTS)),4)
  CONCORD_VER_BASE:=$(word 1,$(CONCORD_VER_PARTS)).$(word 2,$(CONCORD_VER_PARTS)).$(word 3,$(CONCORD_VER_PARTS))
  CONCORD_VER_BUILD:=$(word 4,$(CONCORD_VER_PARTS))
  PKG_UPSTREAM_TAG:=v$(CONCORD_VER_BASE)%2B$(CONCORD_VER_BUILD)
else
  PKG_UPSTREAM_TAG:=v$(CONCORD_ASSET_VER)
endif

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

define Package/chord-tsnet
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Tailscale tsnet runtime library for Concord
  URL:=https://github.com/concord-net/concord
  DEPENDS:=+chord
endef

define Package/chord-tsnet/description
  Installs libconcord_tsnet.so beside /usr/bin/concord. The library is only
  loaded when a Concord profile enables mesh.tailscale.
endef

define Build/Prepare
	rm -rf $(PKG_BUILD_DIR)
	mkdir -p $(PKG_BUILD_DIR)
	tar -xzf $(DL_DIR)/$(PKG_SOURCE) -C $(PKG_BUILD_DIR)
	[ -f "$(PKG_BUILD_DIR)/libconcord_tsnet.so" ] || find "$(PKG_BUILD_DIR)" -maxdepth 2 -type f -name 'libconcord_tsnet.so' -exec cp -f {} "$(PKG_BUILD_DIR)/libconcord_tsnet.so" \;
endef

define Build/Compile
	@test -f "$(PKG_BUILD_DIR)/libconcord_tsnet.so" || { \
		echo "ERROR: libconcord_tsnet.so not found in $(PKG_SOURCE)" >&2; \
		exit 1; \
	}
endef

define Package/chord-tsnet/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/libconcord_tsnet.so $(1)/usr/bin/libconcord_tsnet.so
endef

$(eval $(call BuildPackage,chord-tsnet))
