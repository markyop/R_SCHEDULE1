// PlayEngine domain lock (anti-theft).
//
// A copied engine should not run on a site that is not yours. The check runs once, at boot, before the GPU starts,
// so it costs nothing per frame. It is shared by every console port: the port only passes `license` through
// PlayEngine.create (or nothing, to use the baked defaults below).
//
// How it stays changeable without a rebuild: the list of allowed domains lives in a SIGNED file hosted anywhere
// (CONFIG.licenseUrl). The engine carries only an ECDSA P-256 public key and that URL. To add or change a domain you
// edit the list, re-sign it with your private key and re-upload it — no recompilation. The signature is why the host
// need not be your own server: nobody without your private key can forge a list, wherever the file sits.
//   - tools/pe_sign_license.mjs makes the key pair and signs the list.
//   - docs/11-protection.md is the full reference.
//
// Layers (this file is layer 1 + 3; see the doc):
//   1. origin lock          — hostname checked against the allowlist at boot (here).
//   3. remote signed list   — the allowlist is fetched and its signature verified (here).
// Obfuscation + self-integrity (layer 2) is applied by the production build so the URL and this check cannot simply
// be patched out; it is not in this source file.

// ---- Baked configuration ----------------------------------------------------------------------------------------
// The ONLY part compiled into the engine. Fill publicKey and licenseUrl to turn the protection on. While either is
// empty the engine runs everywhere (development default) and warns once. fallbackDomains keep your real sites
// running even when the remote list cannot be reached.
const CONFIG = {
  publicKey: '',        // base64 of an ECDSA P-256 public key in SPKI form (tools/pe_sign_license.mjs prints it)
  licenseUrl: '',       // URL of the signed license.json, e.g. 'https://cdn.example.com/playengine/license.json'
  fallbackDomains: [],  // permanent domains, allowed even if the remote list is down, e.g. ['playtab.fr']
};

const FETCH_TIMEOUT_MS = 5000;

// Local development hosts are always allowed, so the test bench and local builds never need a license.
function isDevHost(h) {
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' ||
         h.endsWith('.localhost') || h.endsWith('.test') || h === '';
}

// A domain entry matches the exact host or any subdomain of it ('playtab.fr' allows 'jeux.playtab.fr').
function hostAllowed(host, domains) {
  host = String(host || '').toLowerCase();
  return domains.some((d) => {
    d = String(d || '').toLowerCase().replace(/^\.+/, '');
    return d && (host === d || host.endsWith('.' + d));
  });
}

function b64ToBytes(b64) {
  const s = atob(String(b64).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function importVerifyKey(spkiB64) {
  return crypto.subtle.importKey('spki', b64ToBytes(spkiB64), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}

// The file: { v, payload, sig }. payload is base64url(JSON{domains,expires,issued}); sig is base64 of the raw
// (IEEE P1363, 64-byte) ECDSA-P256/SHA-256 signature over the payload STRING's UTF-8 bytes, exactly as stored.
async function verifyLicense(file, key) {
  if (!file || typeof file.payload !== 'string' || typeof file.sig !== 'string') throw new Error('malformed license');
  const payloadBytes = new TextEncoder().encode(file.payload);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64ToBytes(file.sig), payloadBytes);
  if (!ok) throw new Error('bad signature');
  const claims = JSON.parse(new TextDecoder().decode(b64ToBytes(file.payload)));
  if (claims.expires && Date.now() > Date.parse(claims.expires)) throw new Error('license expired');
  if (!Array.isArray(claims.domains)) throw new Error('license has no domains');
  return claims;
}

async function fetchLicense(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    // Cache-busted so a changed list is picked up at the next load, not served stale from the browser cache.
    const sep = url.includes('?') ? '&' : '?';
    const res = await fetch(url + sep + 't=' + Date.now(), { signal: ctl.signal, cache: 'no-store', credentials: 'omit' });
    if (!res.ok) throw new Error('license HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

let warned = false;

// Resolves { allowed, reason, host, domains }. Never throws: the caller decides what a denial means.
//   license === false            -> disabled
//   license === { url, publicKey, fallbackDomains }  -> override the baked CONFIG (any subset)
//   otherwise                    -> the baked CONFIG
// Order: disabled -> unconfigured (allow, dev default) -> dev host -> baked fallback -> remote signed list.
// Fail CLOSED: once a host is not a dev host and not in the fallback list, any fetch or signature failure denies it,
// so blocking the request is not a way around the lock.
export async function checkLicense(license) {
  if (license === false) return { allowed: true, reason: 'disabled' };
  const cfg = { ...CONFIG, ...(license && typeof license === 'object' ? license : {}) };
  const host = (typeof location !== 'undefined' && location.hostname || '').toLowerCase();

  if (!cfg.publicKey || !cfg.licenseUrl) {
    if (!warned && typeof console !== 'undefined') {
      console.warn('[PlayEngine] domain lock not configured (no public key / license URL): running unprotected. See docs/11-protection.md.');
      warned = true;
    }
    return { allowed: true, reason: 'unconfigured', host };
  }
  if (isDevHost(host)) return { allowed: true, reason: 'dev', host };
  if (hostAllowed(host, cfg.fallbackDomains || [])) return { allowed: true, reason: 'fallback', host };

  try {
    const key = await importVerifyKey(cfg.publicKey);
    const claims = await verifyLicense(await fetchLicense(cfg.licenseUrl), key);
    if (hostAllowed(host, claims.domains)) return { allowed: true, reason: 'remote', host, domains: claims.domains };
    return { allowed: false, reason: 'not-listed', host, domains: claims.domains };
  } catch (err) {
    return { allowed: false, reason: 'unverified: ' + (err && err.message || err), host };
  }
}

// Throws a clear error when the host is not allowed; resolves otherwise. Used by PlayEngine.create before boot.
export async function enforceLicense(license) {
  const r = await checkLicense(license);
  if (!r.allowed) {
    const e = new Error('PlayEngine: this domain (' + (r.host || 'unknown') + ') is not licensed to run this engine [' + r.reason + ']');
    e.code = 'PE_LICENSE';
    e.detail = r;
    throw e;
  }
  return r;
}
