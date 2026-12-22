#!/bin/sh
# SPDX-License-Identifier: MIT
#
# Shared configuration, catalog and runtime-rendering helpers for
# chord-addon-xbox. Sourced by /etc/init.d/chord-xbox and the rpcd backend.

XBOX_CATALOG=/usr/share/chord-xbox/cdn-hosts.tsv
XBOX_DOMAINS=/usr/share/chord-xbox/domains.tsv
XBOX_CONFIG_DIR=/etc/chord
XBOX_OVERRIDE_JSON=$XBOX_CONFIG_DIR/overrides.d/20-xbox.json
XBOX_NFT_FILE=$XBOX_CONFIG_DIR/nft.d/10-xbox.nft
XBOX_RUNTIME_DIR=/tmp/chord-xbox
XBOX_DNSMASQ_CONF=$XBOX_RUNTIME_DIR/dnsmasq.conf
XBOX_DNSMASQ_PID=$XBOX_RUNTIME_DIR/dnsmasq.pid
XBOX_ACTIVE_FILE=$XBOX_RUNTIME_DIR/active

xbox_log() {
	logger -t chord-xbox "$*" 2>/dev/null || true
}

xbox_is_ipv4() {
	case "$1" in
		''|*[!0-9.]*|*..*|.*|*.) return 1 ;;
	esac
	printf '%s\n' "$1" | awk -F. '
		NF != 4 { exit 1 }
		{
			for (i = 1; i <= 4; i++) {
				if ($i == "" || length($i) > 3) exit 1
				if ($i !~ /^[0-9]+$/) exit 1
				if (($i + 0) > 255) exit 1
				if (length($i) > 1 && substr($i, 1, 1) == "0") exit 1
			}
		}'
}

xbox_is_domain() {
	case "$1" in
		''|*[!A-Za-z0-9._-]*|.*|*..*|*.) return 1 ;;
	esac
	return 0
}

xbox_is_pattern() {
	case "$1" in
		''|*[!A-Za-z0-9._*-]*|.*|*..*|*.) return 1 ;;
	esac
	return 0
}

xbox_valid_port() {
	case "$1" in
		''|*[!0-9]*) return 1 ;;
	esac
	[ "$1" -ge 1 ] 2>/dev/null && [ "$1" -le 65535 ] 2>/dev/null
}

xbox_normalize_mac() {
	local m
	m=$(printf '%s' "$1" | tr 'A-F' 'a-f' | tr '-' ':')
	case "$m" in
		[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f])
			printf '%s' "$m"
			return 0
			;;
	esac
	return 1
}

_xbox_collect_client() {
	local c
	if xbox_is_ipv4 "$1"; then
		c="$1"
	elif c=$(xbox_normalize_mac "$1"); then
		:
	else
		return 0
	fi
	case " $xbox_clients " in
		*" $c "*) ;;
		*) xbox_clients="${xbox_clients:+$xbox_clients }$c" ;;
	esac
}

_xbox_collect_custom_host() {
	local entry dom ip kept kv
	entry="$1"
	case "$entry" in
		*=*) ;;
		*) return 0 ;;
	esac
	dom="${entry%%=*}"
	ip="${entry#*=}"
	dom=$(printf '%s' "$dom" | tr 'A-Z' 'a-z')
	xbox_is_domain "$dom" || return 0
	xbox_is_ipv4 "$ip" || return 0
	kept=''
	for kv in $xbox_custom_hosts; do
		[ "${kv%%=*}" = "$dom" ] && continue
		kept="${kept:+$kept }$kv"
	done
	xbox_custom_hosts="${kept:+$kept }$dom=$ip"
}

xbox_load_config() {
	[ -r /lib/functions.sh ] && . /lib/functions.sh

	xbox_loaded=1
	xbox_enabled=0
	xbox_mode=global
	xbox_dns_port=15353
	xbox_filter_aaaa=0
	xbox_cn_cname_redirect=1
	xbox_main_ip=''
	xbox_main2_ip=''
	xbox_legacy_ip=''
	xbox_legacy2_ip=''
	xbox_app_ip=''
	xbox_ps_ip=''
	xbox_ns_ip=''
	xbox_ea_ip=''
	xbox_battle_ip=''
	xbox_clients=''
	xbox_custom_hosts=''

	config_load chord_xbox 2>/dev/null || return 0

	config_get_bool xbox_enabled main enabled 0
	config_get xbox_mode main mode global
	case "$xbox_mode" in
		client) ;;
		*) xbox_mode=global ;;
	esac
	config_get xbox_dns_port main dns_port 15353
	xbox_valid_port "$xbox_dns_port" || xbox_dns_port=15353
	config_get_bool xbox_filter_aaaa main filter_aaaa 0
	config_get_bool xbox_cn_cname_redirect main cn_cname_redirect 1

	config_get xbox_main_ip main main_ip ''
	config_get xbox_main2_ip main main2_ip ''
	config_get xbox_legacy_ip main legacy_ip ''
	config_get xbox_legacy2_ip main legacy2_ip ''
	config_get xbox_app_ip main app_ip ''
	config_get xbox_ps_ip main ps_ip ''
	config_get xbox_ns_ip main ns_ip ''
	config_get xbox_ea_ip main ea_ip ''
	config_get xbox_battle_ip main battle_ip ''

	config_list_foreach main clients _xbox_collect_client
	config_list_foreach main custom_hosts _xbox_collect_custom_host
	return 0
}

xbox_get_slot_ip() {
	local v
	case "$1" in
		main_ip) v="$xbox_main_ip" ;;
		main2_ip) v="${xbox_main2_ip:-$xbox_main_ip}" ;;
		legacy_ip) v="$xbox_legacy_ip" ;;
		legacy2_ip) v="${xbox_legacy2_ip:-$xbox_legacy_ip}" ;;
		app_ip) v="$xbox_app_ip" ;;
		ps_ip) v="$xbox_ps_ip" ;;
		ns_ip) v="$xbox_ns_ip" ;;
		ea_ip) v="$xbox_ea_ip" ;;
		battle_ip) v="$xbox_battle_ip" ;;
		*) return 1 ;;
	esac
	[ -n "$v" ] || return 1
	xbox_is_ipv4 "$v" || return 1
	printf '%s' "$v"
}

xbox_count_clients() {
	local n=0 c
	for c in $xbox_clients; do
		n=$((n + 1))
	done
	printf '%s' "$n"
}

xbox_count_hosts() {
	[ -f "$1" ] || { printf '0'; return 0; }
	awk -F '\t' '
		$0 ~ /^[ \t]*#/ || NF < 2 { next }
		$1 ~ /\*/ { next }
		{ n++ }
		END { printf "%d", n + 0 }
	' "$1"
}

# Build a "domain<TAB>value" host map from the catalog and custom_hosts.
# value is either an IPv4 address or a CNAME target domain.
xbox_build_host_map() {
	local out="$1"
	local raw="${out}.raw"
	local main_ip main2_ip legacy_ip legacy2_ip app_ip ps_ip ns_ip ea_ip battle_ip

	mkdir -p "${out%/*}" 2>/dev/null || true

	main_ip=$(xbox_get_slot_ip main_ip 2>/dev/null || true)
	main2_ip=$(xbox_get_slot_ip main2_ip 2>/dev/null || true)
	legacy_ip=$(xbox_get_slot_ip legacy_ip 2>/dev/null || true)
	legacy2_ip=$(xbox_get_slot_ip legacy2_ip 2>/dev/null || true)
	app_ip=$(xbox_get_slot_ip app_ip 2>/dev/null || true)
	ps_ip=$(xbox_get_slot_ip ps_ip 2>/dev/null || true)
	ns_ip=$(xbox_get_slot_ip ns_ip 2>/dev/null || true)
	ea_ip=$(xbox_get_slot_ip ea_ip 2>/dev/null || true)
	battle_ip=$(xbox_get_slot_ip battle_ip 2>/dev/null || true)

	awk -F '\t' -v OFS='\t' \
		-v main_ip="$main_ip" \
		-v main2_ip="$main2_ip" \
		-v legacy_ip="$legacy_ip" \
		-v legacy2_ip="$legacy2_ip" \
		-v app_ip="$app_ip" \
		-v ps_ip="$ps_ip" \
		-v ns_ip="$ns_ip" \
		-v ea_ip="$ea_ip" \
		-v battle_ip="$battle_ip" \
		-v cn_redirect="$xbox_cn_cname_redirect" '
		function slotval(s) {
			if (s == "main_ip") return main_ip
			if (s == "main2_ip") return (main2_ip != "" ? main2_ip : main_ip)
			if (s == "legacy_ip") return legacy_ip
			if (s == "legacy2_ip") return (legacy2_ip != "" ? legacy2_ip : legacy_ip)
			if (s == "app_ip") return app_ip
			if (s == "ps_ip") return ps_ip
			if (s == "ns_ip") return ns_ip
			if (s == "ea_ip") return ea_ip
			if (s == "battle_ip") return battle_ip
			return ""
		}
		FNR == NR {
			if ($0 ~ /^[ \t]*#/ || NF < 3) next
			slot_of[$3] = $2
			next
		}
		{
			if ($0 ~ /^[ \t]*#/ || NF < 3) next
			dom = $3
			val = slotval($2)
			if (val == "") next
			if (cn_redirect == "1" && dom !~ /\*/ && dom ~ /\.xboxlive\.com$/) {
				cnd = dom
				sub(/\.com$/, ".cn", cnd)
				if (cnd in slot_of) {
					cv = slotval(slot_of[cnd])
					if (cv != "") val = cnd
				}
			}
			if (!(dom in seen)) {
				print dom, val
				seen[dom] = 1
			}
		}
	' "$XBOX_CATALOG" "$XBOX_CATALOG" > "$raw" || {
		rm -f "$raw"
		return 1
	}

	awk -F '\t' -v OFS='\t' -v custom="$xbox_custom_hosts" '
		BEGIN {
			printf "# domain\tvalue\n"
			n = split(custom, arr, " ")
			for (i = 1; i <= n; i++) {
				p = index(arr[i], "=")
				if (p > 1) {
					d = substr(arr[i], 1, p - 1)
					custom_dom[d] = 1
				}
			}
		}
		NF >= 2 && !($1 in custom_dom) { print $1, $2 }
		END {
			for (i = 1; i <= n; i++) {
				p = index(arr[i], "=")
				if (p > 1) {
					d = substr(arr[i], 1, p - 1)
					if (!(d in done)) {
						done[d] = 1
						print d, substr(arr[i], p + 1)
					}
				}
			}
		}
	' "$raw" > "$out" || {
		rm -f "$raw"
		return 1
	}
	rm -f "$raw"
	return 0
}

xbox_write_overrides_json() {
	local hosts_file="$1"
	local out="$2"
	local tmp="${out}.tmp.$$"

	mkdir -p "${out%/*}" 2>/dev/null || true

	awk -F '\t' -v custom="$xbox_custom_hosts" '
		function esc(s) {
			gsub(/\\/, "\\\\", s)
			gsub(/"/, "\\\"", s)
			return s
		}
		FNR == NR {
			if ($0 ~ /^[ \t]*#/ || NF < 2) next
			if ($1 ~ /\*/) next
			nh++
			hd[nh] = $1
			hv[nh] = $2
			next
		}
		{
			if ($0 ~ /^[ \t]*#/ || NF < 2) next
			d = $NF
			if (!(d in ov_seen)) {
				ov_seen[d] = 1
				no++
				od[no] = d
			}
		}
		END {
			n = split(custom, arr, " ")
			for (i = 1; i <= n; i++) {
				p = index(arr[i], "=")
				if (p > 1) {
					d = substr(arr[i], 1, p - 1)
					if (!(d in ov_seen)) {
						ov_seen[d] = 1
						no++
						od[no] = d
					}
				}
			}
			printf "{\n  \"hosts\": {"
			for (i = 1; i <= nh; i++) {
				printf "%s\n    \"%s\": \"%s\"", (i > 1 ? "," : ""), esc(hd[i]), esc(hv[i])
			}
			if (nh > 0) printf "\n  "
			printf "},\n  \"overrides\": ["
			for (i = 1; i <= no; i++) {
				printf "%s\n    { \"action\": \"direct\", \"domain\": \"%s\" }", (i > 1 ? "," : ""), esc(od[i])
			}
			if (no > 0) printf "\n  "
			printf "]\n}\n"
		}
	' "$hosts_file" "$XBOX_DOMAINS" > "$tmp" || {
		rm -f "$tmp"
		return 1
	}
	mv -f "$tmp" "$out" || {
		rm -f "$tmp"
		return 1
	}
	chmod 644 "$out" 2>/dev/null || true
	return 0
}

xbox_write_dnsmasq_conf() {
	local hosts_file="$1"
	local out="$2"
	local tmp="${out}.tmp.$$"

	mkdir -p "${out%/*}" 2>/dev/null || true

	{
		printf '# Generated by chord-xbox; do not edit.\n'
		printf 'port=%s\n' "$xbox_dns_port"
		printf 'no-resolv\n'
		printf 'no-hosts\n'
		printf 'local-service\n'
		printf 'server=127.0.0.1#1053\n'
		printf 'pid-file=%s\n' "$XBOX_DNSMASQ_PID"
		if [ "$xbox_filter_aaaa" = "1" ]; then
			printf 'filter-AAAA\n'
		fi
		awk -F '\t' '
			function is_ip4(s) { return s ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ }
			function wild_suffix(d,   n, i, j, parts, out) {
				n = split(d, parts, ".")
				for (i = 1; i <= n; i++)
					if (index(parts[i], "*") > 0) break
				if (i >= n) return ""
				out = parts[i + 1]
				for (j = i + 2; j <= n; j++)
					out = out "." parts[j]
				return out
			}
			$0 ~ /^[ \t]*#/ || NF < 2 { next }
			{
				dom = $1
				val = $2
				if (index(dom, "*") > 0) {
					if (!is_ip4(val)) next
					suf = wild_suffix(dom)
					if (suf == "" || (suf in seen_addr)) next
					seen_addr[suf] = 1
					printf "address=/%s/%s\n", suf, val
				} else if (is_ip4(val)) {
					if (dom in seen_addr) next
					seen_addr[dom] = 1
					printf "address=/%s/%s\n", dom, val
				} else {
					if (dom in seen_cname) next
					seen_cname[dom] = 1
					printf "cname=%s,%s\n", dom, val
				}
			}
		' "$hosts_file"
	} > "$tmp" || {
		rm -f "$tmp"
		return 1
	}
	mv -f "$tmp" "$out" || {
		rm -f "$tmp"
		return 1
	}
	chmod 644 "$out" 2>/dev/null || true
	return 0
}

xbox_write_nft() {
	local out="$1"
	local ips='' macs='' c
	local tmp="${out}.tmp.$$"

	for c in $xbox_clients; do
		if xbox_is_ipv4 "$c"; then
			ips="${ips:+$ips, }$c"
		else
			macs="${macs:+$macs, }$c"
		fi
	done

	mkdir -p "${out%/*}" 2>/dev/null || true

	{
		printf '# Managed by chord-xbox; do not edit.\n'
		printf 'table inet chord {\n'
		printf '\tchain addon_xbox_dns {\n'
		printf '\t\ttype nat hook prerouting priority dstnat - 5; policy accept;\n'
		printf '\t\tiifname "lo" return\n'
		if [ -n "$ips" ]; then
			printf '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } th dport 53 ip saddr { %s } redirect to :%s\n' "$ips" "$xbox_dns_port"
		fi
		if [ -n "$macs" ]; then
			printf '\t\tmeta nfproto ipv4 meta l4proto { tcp, udp } th dport 53 ether saddr { %s } redirect to :%s\n' "$macs" "$xbox_dns_port"
		fi
		printf '\t}\n'
		printf '}\n'
	} > "$tmp" || {
		rm -f "$tmp"
		return 1
	}
	mv -f "$tmp" "$out" || {
		rm -f "$tmp"
		return 1
	}
	chmod 644 "$out" 2>/dev/null || true
	return 0
}

xbox_process_running() {
	local pat="$1" p cmd
	for p in /proc/[0-9]*/cmdline; do
		[ -r "$p" ] || continue
		cmd=$(tr '\000' ' ' < "$p" 2>/dev/null)
		case "$cmd" in
			*"$pat"*) return 0 ;;
		esac
	done
	return 1
}
