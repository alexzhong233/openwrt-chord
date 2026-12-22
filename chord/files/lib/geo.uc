#!/usr/bin/env ucode
// SPDX-License-Identifier: MIT
//
// Pure ucode asset manager for Chord:
//   - updates GeoSite.dat and geoip.metadb into /etc/chord/geodata
//   - updates adblock .mrs presets listed in UCI adblock.preset
//   - downloads and atomically swaps the zashboard UI into /etc/chord/ui
// All downloads go to a temporary file on the same filesystem and are moved
// into place with rename(2), so partial downloads never replace a good asset.

'use strict';

import { readfile, writefile, popen, access, unlink, rename, mkdir, chmod } from 'fs';
import * as uci from 'uci';

const GEODATA_DIR = "/etc/chord/geodata";
const UI_DIR = "/etc/chord/ui";
const GEOSITE_URL = "https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geosite.dat";
const GEOIP_URL = "https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geoip.metadb";
const ADBLOCK_BASE = "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/";
const UI_ZIP_URL = "https://github.com/Zephyruso/zashboard/releases/latest/download/dist.zip";

let cached_downloader = null;

function log_warn(msg) {
	warn("chord-geo: " + msg + "\n");
}

function log_info(msg) {
	print("chord-geo: " + msg + "\n");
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

function parent_dir(path) {
	let i = rindex(path, "/");
	if (i <= 0)
		return "/";
	return substr(path, 0, i);
}

function ensure_dir(path) {
	if (path == "" || path == "/")
		return true;
	if (access(path))
		return true;
	let parts = split(path, "/");
	let cur = "";
	for (let i = 0; i < length(parts); i++) {
		if (parts[i] == "")
			continue;
		cur += "/" + parts[i];
		if (!access(cur)) {
			mkdir(cur, 493);
			if (!access(cur))
				return false;
		}
	}
	return true;
}

function valid_url(url) {
	if (substr(url, 0, 8) != "https://" && substr(url, 0, 7) != "http://")
		return false;
	for (let i = 0; i < length(url); i++) {
		let c = substr(url, i, 1);
		if (c == " " || c == "\t" || c == "\n" || c == "\r" || c == "'" || c == "\"" || c == "`" || c == "\\")
			return false;
	}
	return true;
}

function valid_token(value) {
	let s = as_trim(value);
	if (s == "" || s == "." || s == ".." || length(s) > 128)
		return false;
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		let ok = (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") ||
			(c >= "0" && c <= "9") || c == "_" || c == "-" || c == ".";
		if (!ok)
			return false;
	}
	return true;
}

function detect_downloader() {
	if (cached_downloader != null)
		return cached_downloader;
	let names = ["curl", "wget", "uclient-fetch"];
	for (let i = 0; i < length(names); i++) {
		let r = run_cmd("command -v " + names[i]);
		if (r.code == 0 && trim(r.output) != "") {
			cached_downloader = names[i];
			return cached_downloader;
		}
	}
	cached_downloader = "";
	return "";
}

function download_file(url, tmp_path) {
	if (!valid_url(url)) {
		log_warn("refusing invalid URL: " + url);
		return false;
	}
	let tool = detect_downloader();
	if (tool == "") {
		log_warn("no downloader found (need curl, wget or uclient-fetch)");
		return false;
	}
	unlink(tmp_path);
	let is_https = substr(url, 0, 8) == "https://";
	let cmd;
	if (tool == "curl") {
		let proto = is_https ? "--proto '=https' --proto-redir '=https' " : "";
		cmd = "curl -fsSL " + proto + "--connect-timeout 20 --max-time 120 --retry 2 -o " + shquote(tmp_path) + " " + shquote(url);
	} else if (tool == "wget") {
		let h_only = "";
		if (is_https) {
			let chk = run_cmd("wget --help");
			h_only = index(chk.output, "--https-only") >= 0 ? "--https-only " : "";
		}
		cmd = "wget -q " + h_only + "-T 20 --tries=2 -O " + shquote(tmp_path) + " " + shquote(url);
	} else {
		cmd = "uclient-fetch -q -T 20 -O " + shquote(tmp_path) + " " + shquote(url);
	}

	let r = run_cmd(cmd);
	if (r.code != 0) {
		log_warn("download failed (" + tool + "): " + url + ": " + trim(r.output));
		unlink(tmp_path);
		return false;
	}
	let head = readfile(tmp_path, 1);
	if (head == null || length(head) == 0) {
		log_warn("downloaded file is empty: " + url);
		unlink(tmp_path);
		return false;
	}
	chmod(tmp_path, 420);
	return true;
}

function download_atomic(url, dest) {
	if (!ensure_dir(parent_dir(dest))) {
		log_warn("cannot create directory for " + dest);
		return false;
	}
	let tmp = dest + ".tmp";
	if (!download_file(url, tmp))
		return false;
	if (!rename(tmp, dest)) {
		log_warn("atomic rename failed for " + dest);
		unlink(tmp);
		return false;
	}
	log_info("updated " + dest);
	return true;
}

function resolve_preset(preset) {
	if (preset == "anti_ad" || preset == "anti-ad" || preset == "adblock" ||
	    preset == "ads" || preset == "adguard")
		return "category-ads-all";
	return preset;
}

function apply_github_mirror(url, mirror) {
	let m = as_trim(mirror);
	if (m == "")
		return url;
	let prefixes = ["https://github.com/", "https://raw.githubusercontent.com/"];
	let matched = false;
	for (let i = 0; i < length(prefixes); i++) {
		let p = prefixes[i];
		if (substr(url, 0, length(p)) == p) {
			matched = true;
			break;
		}
	}
	if (!matched)
		return url;
	if (index(m, "{url}") >= 0)
		return replace(m, "{url}", url);
	while (length(m) > 0 && substr(m, length(m) - 1, 1) == "/")
		m = substr(m, 0, length(m) - 1);
	if (m == "")
		return url;
	return m + "/" + url;
}

// Deterministic slug shared with chord-helper's config::safe_slug.
function safe_slug(input) {
	let s = as_trim(input);
	let out = "";
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		let code = ord(c);
		if (code >= 65 && code <= 90)
			c = chr(code + 32);
		let is_alpha = (c >= "a" && c <= "z");
		let is_digit = (c >= "0" && c <= "9");
		if (is_alpha || is_digit) {
			out += c;
			if (length(out) >= 64)
				break;
		} else if (length(out) > 0 && substr(out, length(out) - 1, 1) != "_") {
			out += "_";
			if (length(out) >= 64)
				break;
		}
	}
	while (length(out) > 0 && substr(out, length(out) - 1, 1) == "_")
		out = substr(out, 0, length(out) - 1);
	if (out == "")
		return "custom";
	return out;
}

function strip_mrs_suffix(s) {
	let str = "" + s;
	if (length(str) >= 4) {
		let tail = substr(str, length(str) - 4, 4);
		let low = "";
		for (let i = 0; i < 4; i++) {
			let c = substr(tail, i, 1);
			let code = ord(c);
			if (code >= 65 && code <= 90)
				c = chr(code + 32);
			low += c;
		}
		if (low == ".mrs")
			return substr(str, 0, length(str) - 4);
	}
	return str;
}

function custom_url_basename(url) {
	let s = "" + url;
	let hash = index(s, "#");
	if (hash >= 0)
		s = substr(s, 0, hash);
	let query = index(s, "?");
	if (query >= 0)
		s = substr(s, 0, query);
	let slash = rindex(s, "/");
	let seg = slash >= 0 ? substr(s, slash + 1, length(s)) : s;
	let stem = strip_mrs_suffix(seg);
	if (stem == "")
		return "custom";
	return stem;
}

function has_mrs_url_ext(url) {
	let s = "" + url;
	let hash = index(s, "#");
	if (hash >= 0)
		s = substr(s, 0, hash);
	let query = index(s, "?");
	if (query >= 0)
		s = substr(s, 0, query);
	return strip_mrs_suffix(s) != s;
}

function valid_local_mrs_path(path) {
	let s = "" + path;
	if (substr(s, 0, 1) != "/" || length(s) > 1024)
		return false;
	if (strip_mrs_suffix(s) == s)
		return false;
	if (index(s, "/../") >= 0 || index(s, "/./") >= 0)
		return false;
	let parts = split(s, "/");
	for (let i = 0; i < length(parts); i++) {
		if (parts[i] == ".." || parts[i] == ".")
			return false;
	}
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		let ok = (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") ||
			(c >= "0" && c <= "9") || c == "." || c == "_" || c == "-" || c == "/";
		if (!ok)
			return false;
	}
	return true;
}

function valid_custom_label(name) {
	let s = as_trim(name);
	if (s == "" || length(s) > 64)
		return false;
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		let ok = (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") ||
			(c >= "0" && c <= "9") || c == "." || c == "_" || c == "-" || c == " ";
		if (!ok)
			return false;
	}
	return true;
}

function parse_custom_mrs(entry) {
	let raw = as_trim(entry);
	if (raw == "" || length(raw) > 1024)
		return null;
	if (substr(raw, 0, 1) == "/") {
		if (!valid_local_mrs_path(raw))
			return null;
		return { local: true, path: raw, name: "", url: "" };
	}
	if (substr(raw, 0, 8) != "https://") {
		let bar = index(raw, "|");
		if (bar > 0) {
			let name = as_trim(substr(raw, 0, bar));
			let rest = as_trim(substr(raw, bar + 1, length(raw)));
			if (valid_custom_label(name) && substr(rest, 0, 8) == "https://" && valid_url(rest) && has_mrs_url_ext(rest))
				return { local: false, path: "", name: name, url: rest };
		}
		return null;
	}
	if (!valid_url(raw) || !has_mrs_url_ext(raw))
		return null;
	return { local: false, path: "", name: "", url: raw };
}

function custom_mrs_dest(settings, parsed) {
	let base = parsed.name != "" ? parsed.name : custom_url_basename(parsed.url);
	let slug = safe_slug(base);
	return settings.geodata_dir + "/custom_" + slug + ".mrs";
}

function update_custom_mrs(settings) {
	let cursor = uci.cursor();
	if (cursor)
		cursor.load("chord");
	let entries = cursor ? cursor.get("chord", "adblock", "custom_mrs") : null;
	if (entries == null)
		return true;
	if (type(entries) != "array")
		entries = [entries];

	let ok = true;
	for (let i = 0; i < length(entries); i++) {
		let parsed = parse_custom_mrs(entries[i]);
		if (parsed == null) {
			log_warn("skipping invalid custom_mrs entry: " + as_trim(entries[i]));
			ok = false;
			continue;
		}
		if (parsed.local)
			continue;
		if (!valid_url(parsed.url)) {
			log_warn("refusing invalid custom_mrs URL: " + parsed.url);
			ok = false;
			continue;
		}
		let dest = custom_mrs_dest(settings, parsed);
		let url = apply_github_mirror(parsed.url, settings.github_mirror);
		if (!download_atomic(url, dest))
			ok = false;
	}
	if (!ok)
		log_warn("one or more custom_mrs rules failed to update");
	return ok;
}

function update_adblock(settings) {
	let cursor = uci.cursor();
	if (cursor)
		cursor.load("chord");
	let presets = cursor ? cursor.get("chord", "adblock", "preset") : null;
	if (presets == null)
		presets = [];
	if (type(presets) != "array")
		presets = [presets];

	let ok = true;
	for (let i = 0; i < length(presets); i++) {
		let preset = as_trim(presets[i]);
		if (preset == "")
			continue;
		if (!valid_token(preset) || index(preset, "..") >= 0) {
			log_warn("skipping invalid preset name: " + preset);
			ok = false;
			continue;
		}
		let remote = resolve_preset(preset);
		if (!valid_token(remote) || index(remote, "..") >= 0) {
			log_warn("skipping invalid preset mapping: " + preset);
			ok = false;
			continue;
		}
		let url = apply_github_mirror(ADBLOCK_BASE + remote + ".mrs", settings.github_mirror);
		let dest = settings.geodata_dir + "/" + preset + ".mrs";
		if (!download_atomic(url, dest))
			ok = false;
	}
	if (!update_custom_mrs(settings))
		ok = false;
	if (!ok)
		log_warn("one or more adblock presets failed to update");
	return ok;
}

function update_geodata(settings) {
	let ok = true;
	if (!download_atomic(apply_github_mirror(GEOSITE_URL, settings.github_mirror), settings.geodata_dir + "/GeoSite.dat"))
		ok = false;
	if (!download_atomic(apply_github_mirror(GEOIP_URL, settings.github_mirror), settings.geodata_dir + "/geoip.metadb"))
		ok = false;
	return ok;
}

function detect_extractor() {
	let r = run_cmd("command -v unzip");
	if (r.code == 0 && trim(r.output) != "")
		return "unzip";
	r = run_cmd("command -v bsdtar");
	if (r.code == 0 && trim(r.output) != "")
		return "bsdtar";
	r = run_cmd("command -v busybox");
	if (r.code == 0 && trim(r.output) != "")
		return "busybox";
	return "";
}

function extract_zip(zip_path, dest_dir) {
	let tool = detect_extractor();
	if (tool == "") {
		log_warn("no zip extractor found (need unzip or bsdtar)");
		return false;
	}
	let cmd;
	if (tool == "unzip")
		cmd = "unzip -q -o " + shquote(zip_path) + " -d " + shquote(dest_dir);
	else if (tool == "bsdtar")
		cmd = "bsdtar -xf " + shquote(zip_path) + " -C " + shquote(dest_dir);
	else
		cmd = "busybox unzip -q -o " + shquote(zip_path) + " -d " + shquote(dest_dir);
	let r = run_cmd(cmd);
	if (r.code != 0) {
		log_warn("zip extraction failed: " + trim(r.output));
		return false;
	}
	return true;
}

function is_mountpoint(mp) {
	return run_cmd("mountpoint -q " + shquote(mp)).code == 0;
}

function unmount_ui_bind_mount(home_dir) {
	let mp = home_dir + "/ui";
	if (!is_mountpoint(mp))
		return false;
	let r = run_cmd("umount " + shquote(mp));
	if (r.code != 0) {
		r = run_cmd("umount -l " + shquote(mp));
		if (r.code != 0)
			log_warn("failed to unmount UI bind mount " + mp + ": " + trim(r.output));
	}
	return true;
}

function mount_ui_bind_mount(home_dir) {
	let mp = home_dir + "/ui";
	if (!access(UI_DIR))
		return false;
	run_cmd("mkdir -p " + shquote(mp));
	if (is_mountpoint(mp))
		run_cmd("umount " + shquote(mp));
	let r = run_cmd("mount --bind " + shquote(UI_DIR) + " " + shquote(mp));
	if (r.code != 0) {
		log_warn("failed to bind-mount UI at " + mp + ": " + trim(r.output));
		return false;
	}
	return true;
}

function update_ui(settings) {
	let run_dir = settings.run_dir;
	if (!ensure_dir(run_dir)) {
		log_warn("cannot create run directory " + run_dir);
		return false;
	}
	let zip_path = run_dir + "/ui.dist.zip.tmp";
	if (!download_file(apply_github_mirror(UI_ZIP_URL, settings.github_mirror), zip_path)) {
		log_warn("failed to download UI archive");
		return false;
	}

	let stage = "/etc/chord/.ui.new";
	let old = "/etc/chord/.ui.old";
	run_cmd("rm -rf " + shquote(stage));
	if (!ensure_dir(stage)) {
		unlink(zip_path);
		log_warn("cannot create UI staging directory");
		return false;
	}
	if (!extract_zip(zip_path, stage)) {
		unlink(zip_path);
		run_cmd("rm -rf " + shquote(stage));
		return false;
	}
	unlink(zip_path);

	let src_dir = stage;
	if (!access(stage + "/index.html") && access(stage + "/dist/index.html"))
		src_dir = stage + "/dist";
	if (!access(src_dir + "/index.html")) {
		log_warn("UI archive does not contain index.html");
		run_cmd("rm -rf " + shquote(stage));
		return false;
	}

	let had_ui = access(UI_DIR) ? true : false;
	// Detach the runtime bind mount before moving /etc/chord/ui aside so
	// home_dir/ui never points at the old renamed tree.
	unmount_ui_bind_mount(settings.home_dir);
	run_cmd("rm -rf " + shquote(old));
	if (had_ui) {
		if (!rename(UI_DIR, old)) {
			log_warn("failed to move old UI aside");
			mount_ui_bind_mount(settings.home_dir);
			run_cmd("rm -rf " + shquote(stage));
			return false;
		}
	}
	if (!rename(src_dir, UI_DIR)) {
		log_warn("failed to atomically install new UI");
		if (had_ui)
			rename(old, UI_DIR);
		mount_ui_bind_mount(settings.home_dir);
		run_cmd("rm -rf " + shquote(stage));
		return false;
	}
	if (src_dir != stage)
		run_cmd("rm -rf " + shquote(stage));
	if (had_ui)
		run_cmd("rm -rf " + shquote(old));
	chmod(UI_DIR, 493);

	mount_ui_bind_mount(settings.home_dir);
	log_info("updated UI in " + UI_DIR);
	return true;
}

function read_settings() {
	let cursor = uci.cursor();
	if (cursor)
		cursor.load("chord");
	let global = (cursor ? cursor.get_all("chord", "global") : null) ?? {};
	let run_dir = as_trim(global.run_dir);
	let home_dir = as_trim(global.home_dir);
	let github_mirror = as_trim(global.github_mirror);
	if (run_dir == "")
		run_dir = "/tmp/chord/run";
	if (home_dir == "")
		home_dir = "/tmp/chord/home";
	return {
		run_dir: run_dir,
		home_dir: home_dir,
		geodata_dir: GEODATA_DIR,
		github_mirror: github_mirror
	};
}

function ensure_layout(settings) {
	let dirs = [
		"/etc/chord", "/etc/chord/profiles", GEODATA_DIR,
		"/etc/chord/ruleset", UI_DIR, settings.run_dir
	];
	let ok = true;
	for (let i = 0; i < length(dirs); i++) {
		if (!ensure_dir(dirs[i])) {
			log_warn("cannot create directory " + dirs[i]);
			ok = false;
		}
	}
	return ok;
}

function parse_action() {
	let action = "ensure";
	let known = {
		"ensure": "ensure",
		"update": "all",
		"all": "all",
		"geodata": "geodata",
		"geoip": "geodata",
		"update-geodata": "geodata",
		"update_geodata": "geodata",
		"adblock": "adblock",
		"presets": "adblock",
		"update-adblock": "adblock",
		"update_adblock": "adblock",
		"update-adblock-presets": "adblock",
		"ui": "ui",
		"update-ui": "ui",
		"update_ui": "ui",
		"install-ui": "ui",
		"install_ui": "ui"
	};
	if (type(ARGV) == "array") {
		for (let i = 0; i < length(ARGV); i++) {
			let a = "" + ARGV[i];
			let mapped = known[a];
			if (mapped != null)
				action = mapped;
		}
	}
	return action;
}

let action = parse_action();
let settings = read_settings();

if (action == "ensure") {
	if (!ensure_layout(settings))
		exit(1);
	exit(0);
}

if (!ensure_layout(settings))
	exit(1);

let ok = true;
if (action == "geodata") {
	ok = update_geodata(settings);
} else if (action == "adblock") {
	ok = update_adblock(settings);
} else if (action == "ui") {
	ok = update_ui(settings);
} else {
	// all: update each independently so one failure does not block others.
	if (!update_geodata(settings))
		ok = false;
	if (!update_adblock(settings))
		ok = false;
	if (!update_ui(settings))
		ok = false;
}

if (!ok)
	exit(1);
exit(0);
