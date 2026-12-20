// Optional site access an extension asked for with chrome.permissions.request({ origins }) and the person allowed (Teleparty asks for every
// site before it starts a party). The extension library answered "granted" but Chromium's own extension system never heard of it, so the
// extension's next chrome.scripting.executeScript on that site failed with "Cannot access contents of the page". What was allowed is kept in
// a file of its own beside the profile (not in the settings, which can sync to another computer), and added to the manifest's
// host_permissions each time the extension loads (browser/extension-sites.js applyToDir, the same place "Site access" narrows it).
const fs = require('fs');

const FILE = 'extension-grants.json';
const ORIGIN = /^(<all_urls>|(\*|https?|wss?|ftp):\/\/(\*|\*\.[^/*]+|[^/*]+)\/.*)$/;
const BROAD = /^(<all_urls>|\*:\/\/\*\/\*?|https?:\/\/\*\/\*?)$/;

// The origins of a request the manifest declared (optional, or already granted), cleaned; null when it asks for one it never declared
// (Chrome refuses that too). An extension that declared a sweeping pattern may ask for any site.
function grantable(manifest, origins) {
  const asked = [...new Set((Array.isArray(origins) ? origins : []).filter((o) => typeof o === 'string'))];
  if (!asked.length || asked.length > 50 || !asked.every((o) => ORIGIN.test(o))) return null;
  const declared = [...(manifest?.optional_host_permissions || []), ...(manifest?.host_permissions || [])].filter((d) => typeof d === 'string');
  return asked.every((o) => declared.some((d) => d === o || BROAD.test(d))) ? asked : null;
}

// The manifest with the allowed origins among its host_permissions (only ones it could have asked for).
function withGrants(manifest, origins) {
  const ok = manifest?.manifest_version === 3 ? grantable(manifest, origins) : null;
  if (!ok) return manifest;
  const have = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];
  if (ok.every((o) => have.includes(o))) return manifest;
  return { ...manifest, host_permissions: [...new Set([...have, ...ok])] };
}

// Words for the question: "all websites", or the sites.
function describe(origins) {
  if ((origins || []).some((o) => BROAD.test(o))) return 'all websites';
  const hosts = [...new Set((origins || []).map((o) => o.replace(/^[^:]+:\/\//, '').replace(/\/.*$/, '').replace(/^\*\./, '')))];
  return hosts.length > 3 ? `${hosts.slice(0, 3).join(', ')} and ${hosts.length - 3} more` : hosts.join(', ');
}

function read(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}
function write(file, data) { fs.writeFileSync(file, JSON.stringify(data)); }
function add(file, id, origins) {
  const data = read(file);
  data[id] = [...new Set([...(Array.isArray(data[id]) ? data[id] : []), ...origins])];
  write(file, data);
  return data;
}
function remove(file, id) {
  const data = read(file);
  if (!(id in data)) return;
  delete data[id];
  write(file, data);
}

module.exports = { FILE, grantable, withGrants, describe, read, add, remove };
