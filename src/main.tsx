import React, { Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import { usePathname, navigate } from './lib/router';
import './index.css';

const TermsView = React.lazy(() =>
  import('./components/TermsView').then(m => ({ default: m.TermsView }))
);
const PrivacyView = React.lazy(() =>
  import('./components/PrivacyView').then(m => ({ default: m.PrivacyView }))
);

function Root() {
  const pathname = usePathname();

  if (pathname === '/termos') {
    return (
      <Suspense fallback={<div className="min-h-screen bg-white" />}>
        <TermsView
          onBack={() => navigate('/')}
          onOpenPrivacy={() => navigate('/privacidade')}
        />
      </Suspense>
    );
  }

  if (pathname === '/privacidade') {
    return (
      <Suspense fallback={<div className="min-h-screen bg-white" />}>
        <PrivacyView
          onBack={() => navigate('/')}
          onOpenTerms={() => navigate('/termos')}
        />
      </Suspense>
    );
  }

  return <App />;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
);
