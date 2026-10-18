'use client';

import { useEffect } from 'react';
import { trackSchedule } from '@/lib/tracking';

/** Fires the Schedule CAPI event on mount (used on the thank-you page, the step after a booking). Renders nothing. */
export default function ScheduleEvent() {
  useEffect(() => {
    trackSchedule();
  }, []);
  return null;
}
