// What "Restore settings to their original defaults" resets, in one place: the row's text, the confirmation and the backend all read this.
// Each area lists the settings.json keys it puts back to their defaults (`stored`: keys that are not in DEFAULTS).
// Everything else is left alone: the AI page, widgets, Focus lists, allow-lists, extension pins, the ad blocker choice (it installs an extension), bookmarks, history, API keys and sign-ins.
// test/units/settings-reset-units.js fails when a DEFAULTS key is in neither an area nor its list of kept settings, so a new setting has to be put somewhere.
const AREAS = [
  { id: 'appearance', label: 'appearance', keys: [
    'theme', 'accentColor', 'newTabBackground', 'newTabShuffle', 'newTabWidgetGlass', 'newTabEffect', 'newTabEffectColor', 'newTabEffectAmount',
    'newTabEffectSpeed', 'newTabEffectSize', 'newTabEffectInteract', 'newTabImage', 'newTabClock', 'newTabClockSize', 'newTabClockStyle',
    'newTabClockHours', 'newTabClockSeconds', 'newTabClockDate', 'newTabClockCard', 'newTabClockShadow', 'newTabGreetingFont', 'newTabSearchWidth',
    'newTabName', 'forceDarkWebsites', 'defaultZoom', 'fontSize', 'showBookmarkButton', 'bookmarksBar', 'showAiOffButton', 'extensionsToolbar', 'extensionsDevMode',
    'compactTabs', 'linkPeek', 'tabLayout', 'sideTabsWidth', 'sideTabsCollapsed', 'reduceMotion', 'minimumFontSize', 'focusRings', 'linkHintsKey', 'screenReaderSupport',
    'graphicsMode', 'pinchZoom',
  ], stored: ['siteZoom'] },
  { id: 'search', label: 'search engine', keys: ['searchKeywords', 'bangUsage'], stored: ['searchEngine'] },
  { id: 'startup', label: 'startup', keys: [
    'startup', 'startupPages',
  ] },
  { id: 'privacy', label: 'privacy', keys: [
    'blockThirdPartyCookies', 'sendDoNotTrack', 'sendGpc', 'hideTabActivity', 'hideWindowSize', 'stripTrackingParams', 'fingerprintProtection',
    'webrtcIpProtection', 'blockTrackingPings', 'httpsOnly', 'passkeys', 'safeBrowsing', 'adblock', 'adblockCname', 'cookieConsent', 'warmConnections',
    'signInEmailCodes',
  ] },
  { id: 'permissions', label: 'site permissions', keys: [
    'permissionDefaults',
  ], stored: ['sitePermissions', 'deviceGrants'] },
  { id: 'languages', label: 'languages', keys: [
    'languages', 'spellcheck', 'spellcheckLanguages', 'translateOffer', 'translateTarget', 'translateEngine', 'translateLocalAuto',
  ] },
  { id: 'system', label: 'system settings', keys: [
    'hardwareAcceleration', 'tabSleep', 'tabSleepMode', 'tabSleepMinutes', 'tabSleepHow', 'tabSleepFreePercent', 'tabSleepLumenGb', 'tabSleepMaxAwake',
    'tabSleepKeepPinned', 'tabSleepKeepRecent', 'tabSleepFreezeFirstMinutes', 'tabSleepPressure', 'tabSleepKeepAudio', 'tabSleepKeepForms',
    'tabSleepKeepTransfers', 'tabSleepKeepGroups', 'tabSleepSoonMinutes', 'tabSleepDim', 'tabSleepShowFreed', 'tabSleepOnReturn', 'tabReadyRecent',
    'tabPreload', 'performanceMode', 'proxy', 'secureDns', 'secureDnsCustom', 'keepRunningInBackground', 'downloadDir', 'askWhereToSave', 'pdfViewer', 'readerPrefs', 'autoDownloadUpdates',
    'showWhatsNew', 'organizeOnlyMixed', 'organizeDelaySeconds', 'recordSwitchTimings',
  ] },
];
const keysOf = (area) => [...area.keys, ...(area.stored || [])];
const resetKeys = () => AREAS.flatMap(keysOf);
// "appearance, search engine, startup, privacy, site permissions, languages and system settings"
const areaList = (areas = AREAS) => { const names = areas.map((a) => a.label); return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || ''; };
const FOCUS_MESSAGE = 'Focus mode is on: settings can be reset when it ends.';

module.exports = { AREAS, keysOf, resetKeys, areaList, FOCUS_MESSAGE };
