'use client';

import { useEffect } from 'react';
import { trackLeadForm } from '@/lib/tracking';

/** Fires the Lead_form CAPI event when the application page is opened. Renders nothing. */
export default function LeadFormEvent() {
  useEffect(() => {
    trackLeadForm();
  }, []);
  return null;
}
