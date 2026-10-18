import ApplicationPage from '@/components/pages/ApplicationPage';
import LeadFormEvent from '@/components/LeadFormEvent';
import '@/styles/pages/application.css';

export const metadata = {
  title: 'Apply for Calisthenics Training',
  openGraph: { title: 'Apply for Calisthenics Training' },
};

export default function Page() {
  return (
    <>
      {/* Server-side Lead_form event (Conversions API); replaces the old browser-pixel Lead on this page. */}
      <LeadFormEvent />
      <ApplicationPage />
    </>
  );
}
