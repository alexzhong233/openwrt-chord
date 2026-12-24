'use strict';

'require baseclass';
'require rpc';

var callStatus = rpc.declare({
	object: 'luci.chord',
	method: 'status',
	expect: {}
});

var callServiceAction = rpc.declare({
	object: 'luci.chord',
	method: 'service_action',
	params: ['action'],
	expect: {}
});

var callSwitchCore = rpc.declare({
	object: 'luci.chord',
	method: 'switch_core',
	params: ['core'],
	expect: {}
});

var callListProfiles = rpc.declare({
	object: 'luci.chord',
	method: 'list_profiles',
	expect: {}
});

var callGetProfile = rpc.declare({
	object: 'luci.chord',
	method: 'get_profile',
	params: ['name'],
	expect: {}
});

var callSaveProfile = rpc.declare({
	object: 'luci.chord',
	method: 'save_profile',
	params: ['name', 'content'],
	expect: {}
});

var callDeleteProfile = rpc.declare({
	object: 'luci.chord',
	method: 'delete_profile',
	params: ['name'],
	expect: {}
});

var callUpdateSubscription = rpc.declare({
	object: 'luci.chord',
	method: 'update_subscription',
	params: ['section'],
	expect: {}
});

var callListGroups = rpc.declare({
	object: 'luci.chord',
	method: 'list_groups',
	params: ['profile'],
	expect: {}
});

var callPreviewDns = rpc.declare({
	object: 'luci.chord',
	method: 'preview_dns',
	params: ['profile'],
	expect: {}
});

var callImportAutoDns = rpc.declare({
	object: 'luci.chord',
	method: 'import_auto_dns',
	params: ['profile', 'overwrite', 'reset'],
	expect: {}
});

var callQuickOverride = rpc.declare({
	object: 'luci.chord',
	method: 'quick_override',
	params: ['action', 'domain', 'target_group'],
	expect: {}
});

var callDnsLogs = rpc.declare({
	object: 'luci.chord',
	method: 'dns_logs',
	params: ['limit', 'q', 'client', 'status'],
	expect: {}
});

var callDnsStats = rpc.declare({
	object: 'luci.chord',
	method: 'dns_stats',
	expect: {}
});

var callDnsDevices = rpc.declare({
	object: 'luci.chord',
	method: 'dns_devices',
	expect: {}
});

var callInstallUi = rpc.declare({
	object: 'luci.chord',
	method: 'install_ui',
	expect: {}
});

var callUpdateAdblock = rpc.declare({
	object: 'luci.chord',
	method: 'update_adblock',
	expect: {}
});

var callGetIdentifiers = rpc.declare({
	object: 'luci.chord',
	method: 'get_identifiers',
	expect: {}
});

var callCheckCoreUpdate = rpc.declare({
	object: 'luci.chord',
	method: 'check_core_update',
	params: ['api_url'],
	expect: {}
});

var callUpdateCore = rpc.declare({
	object: 'luci.chord',
	method: 'update_core',
	params: ['url', 'api_url'],
	expect: {}
});

var callTailscaleStatus = rpc.declare({
	object: 'luci.chord',
	method: 'tailscale_status',
	expect: {}
});

var callTailscaleClearState = rpc.declare({
	object: 'luci.chord',
	method: 'tailscale_clear_state',
	expect: {}
});

var callProviderHealth = rpc.declare({
	object: 'luci.chord',
	method: 'provider_health',
	expect: {}
});

return baseclass.extend({
	callStatus: callStatus,
	callServiceAction: callServiceAction,
	callSwitchCore: callSwitchCore,
	callListProfiles: callListProfiles,
	callGetProfile: callGetProfile,
	callSaveProfile: callSaveProfile,
	callDeleteProfile: callDeleteProfile,
	callUpdateSubscription: callUpdateSubscription,
	callListGroups: callListGroups,
	callPreviewDns: callPreviewDns,
	callImportAutoDns: callImportAutoDns,
	callQuickOverride: callQuickOverride,
	callDnsLogs: callDnsLogs,
	callDnsStats: callDnsStats,
	callDnsDevices: callDnsDevices,
	callInstallUi: callInstallUi,
	callUpdateAdblock: callUpdateAdblock,
	callGetIdentifiers: callGetIdentifiers,
	callCheckCoreUpdate: callCheckCoreUpdate,
	callUpdateCore: callUpdateCore,
	callTailscaleStatus: callTailscaleStatus,
	callTailscaleClearState: callTailscaleClearState,
	callProviderHealth: callProviderHealth
});
