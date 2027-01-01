// Apps installed on a device (IPA, APK). They have no hostname, so discovery cannot find them and there is nothing to
// health-check. They are named in the INSTALL_APPS setting, never in this public repo.

const isHttps = (url) => {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** INSTALL_APPS is JSON: [{"name": "...", "kind": "IPA", "url": "https://..."}]. ok is false if any part was unusable. */
export function parseInstallApps(setting = '') {
  if (!text(setting)) return { apps: [], ok: true };
  let list;
  try {
    list = JSON.parse(setting);
  } catch {
    return { apps: [], ok: false };
  }
  if (!Array.isArray(list)) return { apps: [], ok: false };
  const apps = list
    .map((a) => ({ name: text(a?.name), kind: text(a?.kind), url: text(a?.url) }))
    .filter((a) => a.name && isHttps(a.url));
  apps.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  return { apps, ok: apps.length === list.length };
}
