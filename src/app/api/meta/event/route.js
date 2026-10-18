import { NextResponse } from 'next/server';
import { ALLOWED_EVENTS, buildUserData, sendCapiEvent } from '@/lib/meta-capi';

export const runtime = 'nodejs';

const clean = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function cookieValue(req, name) {
  return req.cookies.get(name)?.value || '';
}

function clientIp(req) {
  const fwd = req.headers.get('x-forwarded-for');
  return (fwd ? fwd.split(',')[0].trim() : '') || req.headers.get('x-real-ip') || '';
}

/** Client event time when it is sane (within the last 7 days), otherwise now. */
function eventTime(t) {
  const now = Math.floor(Date.now() / 1000);
  return Number.isInteger(t) && t <= now + 60 && t > now - 7 * 24 * 3600 ? t : now;
}

/** Only the site itself may fire events (blocks cross-site abuse of the public endpoint). */
function sameOrigin(req) {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.get('host');
  } catch {
    return false;
  }
}

/**
 * POST /api/meta/event
 * Body: { event_name, event_id, event_source_url, user, fbp, fbc, custom_data }
 * Always answers 200 so a tracking failure can never break the funnel.
 */
export async function POST(req) {
  if (!sameOrigin(req)) return NextResponse.json({ ok: false, error: 'forbidden' }, { status: 403 });

  let body;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }

  const eventName = clean(body.event_name, 40);
  const eventId = clean(body.event_id, 200);
  if (!ALLOWED_EVENTS.has(eventName) || !eventId) {
    return NextResponse.json({ ok: false, error: 'invalid_event' }, { status: 400 });
  }

  // Meta's own cookies win; the client-supplied values cover cookies the browser did not send.
  const fbp = cookieValue(req, '_fbp') || clean(body.fbp, 200);
  const fbc = cookieValue(req, '_fbc') || clean(body.fbc, 300);

  const userData = buildUserData({
    user: body.user && typeof body.user === 'object' ? body.user : {},
    fbp,
    fbc,
    clientIp: clientIp(req) || clean(body.client_ip_address, 64),
    clientUserAgent: req.headers.get('user-agent') || '',
  });

  const custom = body.custom_data && typeof body.custom_data === 'object' ? body.custom_data : {};
  const customData = {};
  Object.entries(custom).slice(0, 10).forEach(([k, v]) => {
    if (typeof v === 'string') customData[k] = v.slice(0, 200);
    else if (typeof v === 'number' && Number.isFinite(v)) customData[k] = v;
  });

  try {
    const result = await sendCapiEvent({
      eventName,
      eventId,
      eventTime: eventTime(body.event_time),
      eventSourceUrl: clean(body.event_source_url, 1000) || req.headers.get('referer') || '',
      userData,
      customData,
    });
    console.log(`[capi] ${eventName} ${eventId} ->`, result.status, result.error || result.reason || '');
    return NextResponse.json({ ok: true, capi: result.status });
  } catch (err) {
    console.error('[capi] failed', eventName, err);
    return NextResponse.json({ ok: true, capi: 'error' });
  }
}
