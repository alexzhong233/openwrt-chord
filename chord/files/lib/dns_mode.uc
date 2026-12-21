#!/usr/bin/env ucode
// SPDX-License-Identifier: MIT
//
// Pure ucode DNS access-mode helper for Chord.
//
// access_mode = dnat:
//   dnsmasq stays on its normal port; firewall.uc DNATs LAN :53 -> tap :1053.
//
// access_mode = exclusive_53:
//   Chord takes exclusive ownership of :53 interception. dnsmasq is migrated
//   to dns.dnsmasq_backup_port (default 5354) and firewall.uc additionally
//   DNATs router-local :53 traffic to the tap. The original dnsmasq port is
//   recorded in /tmp/chord/run/dns_mode.state and restored by rollback.

'use strict';

import { readfile, writefile, popen, access, unlink, rename, mkdir } from 'fs';
import * as uci from 'uci';

function log_warn(msg) {
	warn("chord-dns-mode: " + msg + "\n");
}

function log_info(msg) {
	print("chord-dns-mode: " + msg + "\n");
}

function shquote(s) {
	let str = "" + s;
	let out = "'";
	for (let i = 0; i < length(str); i++) {
		let c = substr(str, i, 1);
		if (c == "'")
			out += "'\\''";
		else
			out += c;
	}
	return out + "'";
}

function run_cmd(cmd) {
	let p = popen(cmd + " 2>&1", "r");
	if (!p)
		return { code: 127, output: "" };
	let out = p.read("all");
	let rc = p.close();
	if (out == null)
		out = "";
	return { code: rc, output: out };
}

function as_str(v) {
	if (v == null)
		return "";
	return "" + v;
}

function as_trim(v) {
	return trim(as_str(v));
}

function parse_uint(value, def, min, max) {
	let s = as_trim(value);
	if (s == "")
		return def;
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		if (c < "0" || c > "9")
			return def;
	}
	let n = int(s);
	if (n < min || n > max)
		return def;
	return n;
}

function parse_kv(data) {
	let out = {};
	if (data == null)
		return out;
	let lines = split(data, "\n");
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == "" || substr(line, 0, 1) == "#")
			continue;
		let eq = index(line, "=");
		if (eq > 0)
			out[trim(substr(line, 0, eq))] = trim(substr(line, eq + 1));
	}
	return out;
}

function read_settings() {
	let cursor = uci.cursor();
	if (cursor)
		cursor.load("chord");
	let global = (cursor ? cursor.get_all("chord", "global") : null) ?? {};
	let dns = (cursor ? cursor.get_all("chord", "dns") : null) ?? {};
	let run_dir = as_trim(global.run_dir);
	if (run_dir == "")
		run_dir = "/tmp/chord/run";
	let mode = as_trim(dns.access_mode);
	if (mode == "")
		mode = "dnat";
	let backup = parse_uint(dns.dnsmasq_backup_port, 5354, 1, 65535);
	return { run_dir: run_dir, mode: mode, backup_port: backup };
}

function state_path(run_dir) {
	return run_dir + "/dns_mode.state";
}

function read_state(run_dir) {
	let st = parse_kv(readfile(state_path(run_dir)));
	if (length(keys(st)) == 0)
		return null;
	return st;
}

function write_state(run_dir, section, had_port, port) {
	mkdir(run_dir, 493);
	let path = state_path(run_dir);
	let tmp = path + ".tmp";
	let content = "section=" + section + "\n" +
		"had_port=" + (had_port ? "1" : "0") + "\n" +
		"port=" + (port ?? "") + "\n";
	if (writefile(tmp, content) == null)
		return false;
	if (!rename(tmp, path)) {
		unlink(tmp);
		return false;
	}
	return true;
}

function find_dnsmasq_section() {
	let r = run_cmd("uci -q show dhcp");
	if (r.code != 0)
		return "@dnsmasq[0]";
	let lines = split(r.output, "\n");
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		let eq = index(line, "=");
		if (eq <= 0)
			continue;
		let lhs = trim(substr(line, 0, eq));
		let rhs = trim(substr(line, eq + 1));
		if (rhs == "dnsmasq" && substr(lhs, 0, 5) == "dhcp.")
			return substr(lhs, 5);
	}
	return "@dnsmasq[0]";
}

function get_dnsmasq_port(section) {
	let r = run_cmd("uci -q get " + shquote("dhcp." + section + ".port"));
	if (r.code != 0)
		return null;
	let v = trim(r.output);
	if (v == "")
		return null;
	return v;
}

function reload_dnsmasq() {
	if (!access("/etc/init.d/dnsmasq", "x"))
		return true;
	let r = run_cmd("/etc/init.d/dnsmasq reload");
	if (r.code != 0) {
		log_warn("dnsmasq reload failed: " + trim(r.output));
		return false;
	}
	return true;
}

function apply_dnsmasq_port(section, value) {
	let setcmd;
	if (value == null)
		setcmd = "uci -q delete " + shquote("dhcp." + section + ".port");
	else
		setcmd = "uci -q set " + shquote("dhcp." + section + ".port=" + value);
	let r = run_cmd(setcmd + " && uci -q commit dhcp");
	if (r.code != 0) {
		log_warn("failed to update dnsmasq port: " + trim(r.output));
		return false;
	}
	return true;
}

function migrate_dnsmasq(settings) {
	let st = read_state(settings.run_dir);
	let section;
	if (st != null) {
		section = st.section ?? find_dnsmasq_section();
		// Already migrated; keep the recorded original port and just ensure
		// dnsmasq is still using the backup port.
		let current = get_dnsmasq_port(section);
		if (current != "" + settings.backup_port) {
			if (!apply_dnsmasq_port(section, "" + settings.backup_port))
				return false;
			reload_dnsmasq();
		}
		return true;
	}

	section = find_dnsmasq_section();
	let original = get_dnsmasq_port(section);
	let had_port = (original != null);
	if (!write_state(settings.run_dir, section, had_port, original))
		return false;

	if (!apply_dnsmasq_port(section, "" + settings.backup_port)) {
		unlink(state_path(settings.run_dir));
		return false;
	}
	if (!reload_dnsmasq()) {
		// The config change is in place and the state file remains so that
		// rollback/stop can restore the original port.
		return false;
	}
	log_info("migrated dnsmasq to backup port " + settings.backup_port);
	return true;
}

function rollback_dnsmasq(run_dir) {
	let st = read_state(run_dir);
	if (st == null)
		return true;

	let section = st.section ?? find_dnsmasq_section();
	let had_port = (st.had_port == "1");
	let original = st.port;
	if (original == "")
		had_port = false;

	let restore_value = had_port ? original : null;
	if (!apply_dnsmasq_port(section, restore_value))
		return false;

	if (!reload_dnsmasq())
		log_warn("dnsmasq port restored, but reload failed");

	unlink(state_path(run_dir));
	log_info("rolled back dnsmasq port" + (had_port ? " to " + original : " (removed override)"));
	return true;
}

function parse_action() {
	let action = "apply";
	if (type(ARGV) == "array") {
		for (let i = 0; i < length(ARGV); i++) {
			let a = "" + ARGV[i];
			if (a == "apply" || a == "setup")
				action = "apply";
			else if (a == "rollback" || a == "cleanup" || a == "stop" || a == "restore")
				action = "rollback";
			else if (a == "status")
				action = "status";
		}
	}
	return action;
}

let action = parse_action();
let settings = read_settings();

if (action == "rollback") {
	if (!rollback_dnsmasq(settings.run_dir))
		exit(1);
	exit(0);
}

if (action == "status") {
	let st = read_state(settings.run_dir);
	let migrated = (st != null);
	let section = migrated ? (st.section ?? "?") : "?";
	let original = migrated ? (st.port ?? "") : "";
	print("access_mode=" + settings.mode + "\n");
	print("migrated=" + (migrated ? "1" : "0") + "\n");
	print("backup_port=" + settings.backup_port + "\n");
	if (migrated)
		print("dnsmasq_section=" + section + " original_port=" + original + "\n");
	exit(0);
}

let exclusive = (settings.mode == "exclusive_53" || settings.mode == "exclusive");
if (exclusive) {
	if (settings.backup_port == 53) {
		log_warn("dnsmasq_backup_port must not be 53 in exclusive_53 mode");
		exit(1);
	}
	if (!migrate_dnsmasq(settings))
		exit(1);
} else {
	// dnat (or any non-exclusive mode) keeps dnsmasq on its normal port.
	if (!rollback_dnsmasq(settings.run_dir))
		exit(1);
}

exit(0);
