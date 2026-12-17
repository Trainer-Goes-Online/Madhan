/**
 * Duplicate protection for the opt-in form and the booking calendar (browser side only).
 *
 * - Opt-in: after a lead is submitted, the same browser cannot submit again for LEAD_COOLDOWN_MS.
 *   The same email OR phone typed again inside that window is also refused. Another device or browser is NOT
 *   covered: there is no server-side store, so that needs a database/GHL-side check.
 * - Booking: once a call is booked (calendar "booking complete" message or the thank-you page), the calendar
 *   is replaced by an "already booked" panel for BOOKING_LOCK_MS.
 *
 * State lives in localStorage and is mirrored into a first-party cookie (timestamps only, no personal data),
 * so clearing one of the two does not reopen the form.
 */

import { BOOKING_PATH } from '@/lib/config';

export const LEAD_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const BOOKING_LOCK_MS = 72 * 60 * 60 * 1000;
export const THANK_YOU_PATH = '/thank-you-page-';

const LS_LEADS = 'cx_dd_leads'; // [{ em, ph, ts }]
const LS_BOOKED = 'cx_dd_booked'; // timestamp
const CK_LEAD = 'cx_dd_l';
const CK_BOOKED = 'cx_dd_b';

const normEmail = (v) => String(v || '').trim().toLowerCase();
const normPhone = (v) => {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : d; // compare national numbers: +91 98765 43210 == 09876543210
};

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}
function readCookie(name) {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? Number(m[1]) || 0 : 0;
}
function writeCookie(name, ts, maxAgeMs) {
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${ts}; Max-Age=${Math.ceil(maxAgeMs / 1000)}; Path=/; SameSite=Lax${secure}`;
}

function recentLeads(now = Date.now()) {
  const list = readJson(LS_LEADS);
  return (Array.isArray(list) ? list : []).filter((x) => x && now - x.ts < LEAD_COOLDOWN_MS);
}

/** Timestamp of the latest lead submitted from this browser inside the cooldown, or 0. */
export function activeLeadTs(now = Date.now()) {
  const fromLs = recentLeads(now).reduce((m, x) => Math.max(m, x.ts), 0);
  const fromCookie = readCookie(CK_LEAD);
  const ts = Math.max(fromLs, fromCookie);
  return ts && now - ts < LEAD_COOLDOWN_MS ? ts : 0;
}

/** Timestamp of the latest booking made from this browser inside the lock window, or 0. */
export function activeBookingTs(now = Date.now()) {
  let ls = 0;
  try { ls = Number(JSON.parse(localStorage.getItem(LS_BOOKED) || '0')) || 0; } catch { /* noop */ }
  const ts = Math.max(ls, readCookie(CK_BOOKED));
  return ts && now - ts < BOOKING_LOCK_MS ? ts : 0;
}

/** Where a returning visitor should go instead of seeing the form again. */
export function returnPath() {
  return activeBookingTs() ? THANK_YOU_PATH : BOOKING_PATH;
}

/** True when this email or phone was already submitted from this browser inside the cooldown. */
export function isRecentIdentity(email, phone, now = Date.now()) {
  const em = normEmail(email);
  const ph = normPhone(phone);
  return recentLeads(now).some((x) => (em && x.em === em) || (ph && x.ph && x.ph === ph));
}

/**
 * Records a submission. Call it BEFORE the network request leaves, so a second click, a second tab or a
 * back-button resubmit already sees it. Returns false if this identity is already inside the cooldown.
 */
export function claimLead(email, phone) {
  const now = Date.now();
  if (isRecentIdentity(email, phone, now)) return false;
  const list = recentLeads(now);
  list.push({ em: normEmail(email), ph: normPhone(phone), ts: now });
  writeJson(LS_LEADS, list);
  writeCookie(CK_LEAD, now, LEAD_COOLDOWN_MS);
  return true;
}

export function markBooked() {
  const now = Date.now();
  try { localStorage.setItem(LS_BOOKED, JSON.stringify(now)); } catch { /* noop */ }
  writeCookie(CK_BOOKED, now, BOOKING_LOCK_MS);
}
