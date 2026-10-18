/**
 * Server-side Meta Conversions API sender. Import from route handlers only.
 *
 * The browser posts raw (normalised) identifiers to /api/meta/event; everything is hashed here so the
 * hashing rules live in one place. IP and user-agent come from the request headers, which is more
 * reliable than anything the browser can report.
 */
import crypto from 'crypto';

const GRAPH_VERSION = 'v25.0';

// Only these can be fired through the public route.
export const ALLOWED_EVENTS = new Set(['Lead', 'Schedule', 'AddToCart', 'Lead_form']);
// Standard Meta events; anything else goes out as a custom event (same endpoint, same shape).
const STANDARD_EVENTS = new Set(['Lead', 'Schedule', 'AddToCart']);

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const str = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const norm = {
  email: (v) => str(v).toLowerCase(),
  phone: (v) => str(v, 40).replace(/\D/g, '').replace(/^0+/, ''),
  name: (v) =>
    str(v).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\s-]/gu, '').trim(),
  country: (v) => str(v, 2).toLowerCase(),
  plain: (v) => str(v).toLowerCase(),
};

/** Builds user_data. Missing identifiers are omitted rather than sent as empty hashes. */
export function buildUserData({ user = {}, fbp, fbc, clientIp, clientUserAgent }) {
  const em = norm.email(user.email);
  const ph = norm.phone(user.phone);
  const fn = norm.name(user.first_name);
  const ln = norm.name(user.last_name);
  const country = norm.country(user.country);
  const ext = norm.plain(user.external_id);

  // Same external_id the pixel and the webhook payload use, plus the email hash for cross-device matching.
  const externalIds = [ext && sha256(ext), em && sha256(em)].filter(Boolean);

  return {
    ...(em && { em: [sha256(em)] }),
    ...(ph && { ph: [sha256(ph)] }),
    ...(fn && { fn: [sha256(fn)] }),
    ...(ln && { ln: [sha256(ln)] }),
    ...(country && { country: [sha256(country)] }),
    ...(externalIds.length && { external_id: externalIds }),
    ...(fbp && { fbp }),
    ...(fbc && { fbc }),
    ...(clientIp && { client_ip_address: clientIp }),
    ...(clientUserAgent && { client_user_agent: clientUserAgent }),
  };
}

export async function sendCapiEvent({ eventName, eventId, eventTime, eventSourceUrl, userData, customData }) {
  const pixelId = process.env.META_PIXEL_ID || process.env.NEXT_PUBLIC_META_PIXEL_ID;
  const token = process.env.META_CAPI_ACCESS_TOKEN;
  if (!pixelId || !token) return { status: 'skipped', reason: 'env_missing' };

  const body = {
    data: [
      {
        event_name: eventName,
        event_time: eventTime,
        event_id: eventId,
        action_source: 'website',
        event_source_url: eventSourceUrl,
        user_data: userData,
        ...(customData && Object.keys(customData).length && { custom_data: customData }),
      },
    ],
    ...(process.env.META_TEST_EVENT_CODE && { test_event_code: process.env.META_TEST_EVENT_CODE }),
  };

  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${pixelId}/events?access_token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return { status: 'error', error: json?.error?.message || `HTTP ${res.status}` };
  return { status: 'sent', events_received: json.events_received, standard: STANDARD_EVENTS.has(eventName) };
}
