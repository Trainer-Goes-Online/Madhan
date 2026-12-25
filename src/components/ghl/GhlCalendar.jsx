'use client';

import { useEffect, useState } from 'react';
import Script from 'next/script';
import { attributionQuery, getSavedLead, trackSchedule } from '@/lib/tracking';
import { GHL_CALENDAR_URL } from '@/lib/config';
import { THANK_YOU_PATH, activeBookingTs } from '@/lib/dedupe';

/**
 * GHL calendar widget embed (link set by NEXT_PUBLIC_GHL_CALENDAR_URL). Prefills the lead captured
 * by the popup form and forwards UTM / click IDs so they land on the GHL contact.
 */
export default function GhlCalendar({ className }) {
  const [frame, setFrame] = useState(null);
  // 'booked' = a call is already booked from this browser (or was just booked): the calendar is not shown.
  const [booked, setBooked] = useState(false);

  useEffect(() => {
    if (activeBookingTs()) {
      setBooked(true);
      return;
    }
    let url;
    try {
      url = new URL(GHL_CALENDAR_URL);
    } catch {
      console.warn('[calendar] NEXT_PUBLIC_GHL_CALENDAR_URL is not a valid URL:', GHL_CALENDAR_URL);
      return;
    }
    attributionQuery().forEach((v, k) => url.searchParams.set(k, v));
    const lead = getSavedLead();
    if (lead) {
      if (lead.firstName) url.searchParams.set('first_name', lead.firstName);
      if (lead.lastName) url.searchParams.set('last_name', lead.lastName);
      if (lead.email) url.searchParams.set('email', lead.email);
      if (lead.phone) url.searchParams.set('phone', lead.phone);
    }
    // form_embed.js auto-resizes iframes whose id is "<widgetId>_<timestamp>".
    const widgetId = url.pathname.split('/').filter(Boolean).pop() || 'calendar';
    setFrame({ id: `${widgetId}_${Date.now()}`, src: url.toString() });
  }, []);

  // The GHL widget posts a message to the parent page when a booking is confirmed
  // (["msgsndr-booking-complete", {...}]). That is the Schedule moment.
  useEffect(() => {
    const onMessage = (e) => {
      if (!/(leadconnectorhq|msgsndr)\.com$/.test(new URL(e.origin).hostname)) return;
      let text = '';
      try { text = typeof e.data === 'string' ? e.data : JSON.stringify(e.data); } catch { return; }
      if (/msgsndr-booking-complete|booking[-_ ]?complete/i.test(text)) {
        trackSchedule(); // also locks the calendar for this browser
        // Remove the calendar right away so a double click / second submit inside the widget is impossible,
        // then continue to the thank-you page.
        setBooked(true);
        setTimeout(() => window.location.assign(THANK_YOU_PATH), 2500);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return (
    <div className={className} is-preview="false">
      {!booked && (
        <p className="calendar-refresh-note">
          Can&apos;t see the booking calendar?{' '}
          <button type="button" onClick={() => window.location.reload()}>Refresh the page</button>
        </p>
      )}
      <div id="calendarAppointmentBookingMain">
        {booked ? (
          <div style={{ textAlign: 'center', padding: '40px 20px', color: '#101828', fontFamily: 'inherit' }}>
            <h2 style={{ margin: '0 0 12px', fontSize: 22 }}>Your strategy call is already booked</h2>
            <p style={{ margin: '0 0 20px', lineHeight: 1.5 }}>
              We have your slot. To change the time, use the reschedule link in your confirmation email or WhatsApp message.
            </p>
            <a href={THANK_YOU_PATH} style={{ color: '#188bf6', fontWeight: 700 }}>View my booking details</a>
          </div>
        ) : frame ? (
          <>
            <iframe
              src={frame.src}
              id={frame.id}
              title="Book a call"
              scrolling="no"
              style={{ width: '100%', border: 'none', overflow: 'hidden', minHeight: 700 }}
            ></iframe>
            <Script src="https://link.msgsndr.com/js/form_embed.js" strategy="afterInteractive" />
          </>
        ) : (
          <div id="appointment_widgets--revamp" className="hl-app">
            <div>
              <div className="calendars-ellipsis-loader">
                <div>
                  <div className="bt-spinner" style={{ borderTopColor: '#155eef' }}></div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
