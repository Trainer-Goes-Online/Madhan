/**
 * Lead tracking for Meta Event Match Quality (EMQ).
 *
 * - Captures first-touch + last-touch attribution (UTMs, fbclid, Meta ad params) across pages.
 * - Maintains _fbp / _fbc cookies and a persistent external_id.
 * - Builds a CAPI-ready payload (plain + SHA-256 hashed user data) and POSTs it to the webhook.
 * - Fires every Meta conversion event (Lead, Schedule, AddToCart, Lead_form) server-side through
 *   /api/meta/event (Conversions API). The browser Pixel only sends PageView.
 */
import { META_PIXEL_ID, WEBHOOK_URL, FETCH_CLIENT_IP } from '@/lib/config';
import { markBooked } from '@/lib/dedupe';

const CAPI_ENDPOINT = '/api/meta/event';

const LS = {
  first: 'cx_first_touch',
  last: 'cx_last_touch',
  eid: 'cx_eid',
  am: 'cx_am',
  lead: 'cx_lead',
  atc: 'cx_atc',
  sched: 'cx_sched',
};

const ATTR_KEYS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'fbclid', 'gclid', 'wbraid', 'gbraid', 'ttclid', 'msclkid',
  'ad_id', 'adset_id', 'campaign_id', 'ad_name', 'adset_name', 'campaign_name',
  'placement', 'site_source_name', 'h_ad_id',
];

const NINETY_DAYS = 90 * 24 * 60 * 60;

/* ---------------- storage helpers ---------------- */
const store = {
  get(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
  },
};

export function getCookie(name) {
  const m = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[.$?*|{}()[\]\\/+^]/g, '\\$&') + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : '';
}

function rootDomain() {
  const host = location.hostname;
  if (/^[\d.]+$/.test(host) || host === 'localhost') return '';
  const parts = host.split('.');
  return parts.length > 2 ? '.' + parts.slice(-2).join('.') : '.' + host;
}

function setCookie(name, value, maxAge = NINETY_DAYS) {
  const domain = rootDomain();
  document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/; SameSite=Lax${
    domain ? `; Domain=${domain}` : ''
  }${location.protocol === 'https:' ? '; Secure' : ''}`;
}

/* ---------------- identity ---------------- */
function uuid() {
  if (crypto?.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function getExternalId() {
  let id = '';
  try { id = localStorage.getItem(LS.eid) || ''; } catch { /* noop */ }
  if (!id) {
    id = uuid();
    try { localStorage.setItem(LS.eid, id); } catch { /* noop */ }
  }
  return id;
}

/** _fbc must be refreshed whenever a new fbclid arrives. */
function syncFbc(fbclid) {
  if (!fbclid) return;
  const existing = getCookie('_fbc');
  if (existing && existing.endsWith('.' + fbclid)) return;
  setCookie('_fbc', `fb.1.${Date.now()}.${fbclid}`);
}

/** Pixel normally sets _fbp; if it was blocked we still want a stable browser id for CAPI. */
function ensureFbp() {
  let fbp = getCookie('_fbp');
  if (!fbp) {
    fbp = `fb.1.${Date.now()}.${Math.floor(1e9 + Math.random() * 9e9)}`;
    setCookie('_fbp', fbp);
  }
  return fbp;
}

/* ---------------- attribution ---------------- */
export function captureAttribution() {
  const params = new URLSearchParams(location.search);
  const found = {};
  ATTR_KEYS.forEach((k) => {
    const v = params.get(k);
    if (v) found[k] = v.slice(0, 500);
  });

  syncFbc(found.fbclid);
  getExternalId();

  const touch = {
    ...found,
    landing_page: location.href,
    referrer: document.referrer || '',
    timestamp: new Date().toISOString(),
  };

  if (!store.get(LS.first)) store.set(LS.first, touch);
  // Only overwrite last-touch when this visit carries campaign data.
  if (Object.keys(found).length || !store.get(LS.last)) store.set(LS.last, touch);
}

export function getAttribution() {
  const first = store.get(LS.first) || {};
  const last = store.get(LS.last) || {};
  const flat = {};
  ATTR_KEYS.forEach((k) => {
    flat[k] = last[k] || first[k] || '';
  });
  return { flat, first, last };
}

/** Query string to forward attribution into the GHL calendar so it lands on the contact. */
export function attributionQuery() {
  const { flat } = getAttribution();
  const out = new URLSearchParams();
  Object.entries(flat).forEach(([k, v]) => v && out.set(k, v));
  return out;
}

/* ---------------- normalisation + hashing ---------------- */
const norm = {
  email: (v) => String(v || '').trim().toLowerCase(),
  name: (v) => String(v || '').trim().toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\s-]/gu, '').trim(),
  phone: (v) => String(v || '').replace(/\D/g, '').replace(/^0+/, ''),
  plain: (v) => String(v || '').trim().toLowerCase(),
};

async function sha256(value) {
  if (!value || !crypto?.subtle) return '';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function getClientIp() {
  if (!FETCH_CLIENT_IP) return '';
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1500);
    const res = await fetch('https://api64.ipify.org?format=json', { signal: ctrl.signal });
    clearTimeout(t);
    const data = await res.json();
    return data.ip || '';
  } catch {
    return '';
  }
}

function deviceType() {
  const w = window.innerWidth;
  if (w < 768) return 'mobile';
  if (w < 1100) return 'tablet';
  return 'desktop';
}

/* ---------------- phone -> dial code / country ---------------- */
// Longest-prefix match so "+44 7700 900123" typed without the country picker still yields a country.
// +1 and +7 are shared by several countries, so they get a dial code but no country guess.
const DIAL_TO_ISO = {
  '91': 'in', '44': 'gb', '61': 'au', '64': 'nz', '65': 'sg', '60': 'my', '971': 'ae', '966': 'sa', '974': 'qa',
  '968': 'om', '965': 'kw', '973': 'bh', '92': 'pk', '880': 'bd', '94': 'lk', '977': 'np', '49': 'de', '33': 'fr',
  '39': 'it', '34': 'es', '31': 'nl', '41': 'ch', '46': 'se', '47': 'no', '45': 'dk', '353': 'ie', '351': 'pt',
  '48': 'pl', '27': 'za', '234': 'ng', '254': 'ke', '20': 'eg', '55': 'br', '52': 'mx', '54': 'ar', '81': 'jp',
  '82': 'kr', '86': 'cn', '852': 'hk', '66': 'th', '62': 'id', '63': 'ph', '84': 'vn', '90': 'tr', '972': 'il',
};
const SHARED_DIALS = ['1', '7'];

function splitInternational(digits) {
  for (const len of [3, 2, 1]) {
    const code = digits.slice(0, len);
    if (DIAL_TO_ISO[code]) return { dial: code, iso: DIAL_TO_ISO[code] };
    if (len === 1 && SHARED_DIALS.includes(code)) return { dial: code, iso: '' };
  }
  return { dial: '', iso: '' };
}

/* ---------------- lead submission ---------------- */
/**
 * @param {{firstName:string,lastName:string,email:string,dialCode:string,countryIso:string,phone:string}} form
 */
export async function submitLead(form) {
  const eventId = `lead.${getExternalId()}.${Date.now()}`;
  const eventTime = Math.floor(Date.now() / 1000);

  const email = norm.email(form.email);
  let dial = norm.phone(form.dialCode);
  const local = norm.phone(form.phone);
  const phoneDigits = local.startsWith(dial) && local.length > 10 ? local : dial + local;
  let countryIso = form.countryIso;
  if (!dial) {
    // International number typed with a leading "+": work the country out from the dial code.
    const guess = splitInternational(phoneDigits);
    dial = guess.dial;
    countryIso = countryIso || guess.iso;
  }
  const fn = norm.name(form.firstName);
  const ln = norm.name(form.lastName);
  const country = norm.plain(countryIso);
  const externalId = getExternalId();

  const fbp = ensureFbp();
  const fbc = getCookie('_fbc');
  const { flat, first, last } = getAttribution();

  const [emH, phH, fnH, lnH, countryH, extH, ip] = await Promise.all([
    sha256(email), sha256(phoneDigits), sha256(fn), sha256(ln), sha256(country), sha256(externalId), getClientIp(),
  ]);

  const firstName = String(form.firstName).trim();
  const lastName = String(form.lastName).trim();

  const payload = {
    // Flat contact + UTM fields: easy mapping in GHL / Zapier / Make
    first_name: firstName,
    last_name: lastName,
    full_name: `${firstName} ${lastName}`.trim(),
    email,
    phone: `+${phoneDigits}`,
    phone_country_code: `+${dial}`,
    country: country.toUpperCase(),
    ...flat,

    // Meta Conversions API shaped event
    event_name: 'Lead',
    event_id: eventId,
    event_time: eventTime,
    event_source_url: location.href,
    action_source: 'website',
    user_data: {
      em: [emH],
      ph: [phH],
      fn: [fnH],
      ln: [lnH],
      country: [countryH],
      external_id: [extH],
      fbp,
      fbc,
      client_user_agent: navigator.userAgent,
      client_ip_address: ip,
    },
    custom_data: {
      content_name: 'Strategy Call Application',
      content_category: 'Calisthenics Coaching',
      lead_type: 'strategy_call',
    },
    pixel_id: META_PIXEL_ID,

    // Raw identifiers (unhashed) for your own CRM / debugging
    identifiers: { external_id: externalId, fbp, fbc, fbclid: flat.fbclid, client_ip_address: ip },
    attribution: { first_touch: first, last_touch: last },
    page: {
      url: location.href,
      path: location.pathname,
      title: document.title,
      referrer: document.referrer,
    },
    device: {
      user_agent: navigator.userAgent,
      language: navigator.language,
      languages: navigator.languages?.join(',') || '',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      screen: `${screen.width}x${screen.height}`,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      device_type: deviceType(),
    },
    form: { name: 'Strategy Call Application', submitted_at: new Date().toISOString() },
  };

  // Persist for the booking page (calendar prefill) and pixel advanced matching on later pages.
  store.set(LS.lead, {
    firstName, lastName, email, phone: `+${phoneDigits}`, savedAt: Date.now(),
  });
  const am = { em: email, ph: phoneDigits, fn, ln, country, external_id: externalId };
  store.set(LS.am, am);

  // Lead goes to Meta only through CAPI (same event_id as the webhook payload, so any copy of this event
  // that the webhook workflow forwards to Meta is deduplicated). The Pixel just gets the advanced-matching
  // data stored above for later PageViews.
  await Promise.all([
    postWebhook(payload),
    sendCapi('Lead', {
      eventId,
      eventTime,
      user: { email, phone: phoneDigits, first_name: fn, last_name: ln, country, external_id: externalId },
      fbp,
      fbc: resolveFbc(),
      customData: payload.custom_data,
    }),
  ]);
  return payload;
}

/** _fbc from the cookie, or rebuilt from the captured fbclid when the cookie is missing (iOS / in-app browsers). */
function resolveFbc() {
  const cookie = getCookie('_fbc');
  if (cookie) return cookie;
  const { flat, last, first } = getAttribution();
  if (!flat.fbclid) return '';
  const touch = last.fbclid ? last : first;
  const clickTs = Date.parse(touch.timestamp) || Date.now();
  return `fb.1.${clickTs}.${flat.fbclid}`;
}

/** Identity saved from the popup form (phone is stored as +digits). Empty for visitors who never submitted it. */
function savedUser() {
  const lead = getSavedLead();
  const am = store.get(LS.am) || {};
  return {
    email: lead?.email || am.em || '',
    phone: lead?.phone || am.ph || '',
    first_name: lead?.firstName || am.fn || '',
    last_name: lead?.lastName || am.ln || '',
    country: am.country || '',
    external_id: getExternalId(),
  };
}

/**
 * Sends one event to Meta through our server (/api/meta/event -> Conversions API).
 * Never throws and never blocks the funnel; keepalive lets it finish during a page navigation.
 */
export async function sendCapi(eventName, { eventId, eventTime, user, fbp, fbc, customData } = {}) {
  const body = JSON.stringify({
    event_name: eventName,
    event_id: eventId,
    event_time: eventTime || Math.floor(Date.now() / 1000),
    event_source_url: location.href,
    user: user || savedUser(),
    fbp: fbp || ensureFbp(),
    fbc: fbc || resolveFbc(),
    custom_data: customData || {},
  });
  try {
    await Promise.race([
      fetch(CAPI_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
  } catch {
    try { navigator.sendBeacon?.(CAPI_ENDPOINT, new Blob([body], { type: 'application/json' })); } catch { /* noop */ }
  }
}

const LEAD_CUSTOM_DATA = {
  content_name: 'Strategy Call Application',
  content_category: 'Calisthenics Coaching',
  lead_type: 'strategy_call',
};

/** AddToCart: first landing-page CTA click per browser. event_id = sha256(fbp|atc), so repeats dedupe at Meta too. */
export async function trackAddToCart() {
  try {
    if (localStorage.getItem(LS.atc)) return;
    localStorage.setItem(LS.atc, '1'); // optimistic: set before the request leaves
  } catch { /* storage blocked: fall through, Meta's event_id dedupe still applies */ }
  const fbp = ensureFbp();
  const eventId = await sha256(`${fbp}|atc`) || `atc.${getExternalId()}`;
  await sendCapi('AddToCart', { eventId, fbp, customData: { content_name: LEAD_CUSTOM_DATA.content_name, content_category: LEAD_CUSTOM_DATA.content_category } });
}

/** Schedule: a call was booked. One event per popup submission (event_id is derived from it). */
export async function trackSchedule() {
  markBooked(); // booking confirmed: lock the calendar for this browser (see dedupe.js)
  const lead = getSavedLead();
  const eventId = `schedule.${getExternalId()}${lead?.savedAt ? `.${lead.savedAt}` : ''}`;
  try {
    if (localStorage.getItem(LS.sched) === eventId) return;
    localStorage.setItem(LS.sched, eventId);
  } catch { /* noop */ }
  await sendCapi('Schedule', {
    eventId,
    customData: { content_name: 'Strategy Call', content_category: LEAD_CUSTOM_DATA.content_category, lead_type: LEAD_CUSTOM_DATA.lead_type },
  });
}

/** Lead_form: someone opened the /application form page. Once per tab session. */
export async function trackLeadForm() {
  try {
    if (sessionStorage.getItem('cx_leadform')) return;
    sessionStorage.setItem('cx_leadform', '1');
  } catch { /* noop */ }
  await sendCapi('Lead_form', {
    eventId: `lead_form.${getExternalId()}.${Date.now()}`,
    customData: { content_name: 'Application Form', content_category: LEAD_CUSTOM_DATA.content_category },
  });
}

async function postWebhook(payload) {
  if (!WEBHOOK_URL) {
    console.warn('[tracking] NEXT_PUBLIC_WEBHOOK_URL is not set; lead payload:', payload);
    return;
  }
  const body = JSON.stringify(payload);
  const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);

  try {
    // A non-2xx response means the request was delivered, so only network/CORS errors fall through.
    await withTimeout(
      fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      }),
      4000,
    );
  } catch {
    // CORS-restricted endpoints reject the JSON preflight; resend as a "simple" text/plain request.
    try {
      const ok = navigator.sendBeacon?.(WEBHOOK_URL, new Blob([body], { type: 'text/plain' }));
      if (!ok) {
        await fetch(WEBHOOK_URL, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body, keepalive: true });
      }
    } catch { /* swallow */ }
  }
}

const LEAD_TTL = 14 * 24 * 60 * 60 * 1000;
export function getSavedLead() {
  const lead = store.get(LS.lead);
  if (!lead || Date.now() - (lead.savedAt || 0) > LEAD_TTL) return null;
  return lead;
}
