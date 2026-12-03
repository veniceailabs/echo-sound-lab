import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { StudioEngineProvider } from './context/StudioEngineProvider';
import { ViewportProvider } from './context/ViewportContext';
import { UserTierProvider } from './context/UserTierContext';
import { FlavorProvider } from './context/FlavorContext';
import LandingPage from './components/LandingPage';
import PricingPage from './components/PricingPage';
import PublicDownloadPage from './components/PublicDownloadPage';
import ProductOpsDashboard from './components/ProductOpsDashboard';
import AdminQueueDashboard from './components/AdminQueueDashboard';
import ReleaseGatesDashboard from './components/ReleaseGatesDashboard';
import { FEATURE_FLAGS } from './config/featureFlags';
import './i18n';
import '../index.css';

export type AppRoute = 'app' | 'pricing' | 'landing' | 'download' | 'ops' | 'admin' | 'release_gates';

const VISITED_KEY = 'echo.soundlab.visited.v1';

function getInitialRoute(): AppRoute {
  if (typeof window === 'undefined') {
    return 'landing';
  }

  if (window.location.pathname.startsWith('/download/')) {
    return 'download';
  }
  if (window.location.pathname.startsWith('/admin/release-gates')) {
    return 'release_gates';
  }
  if (window.location.pathname.startsWith('/admin')) {
    return 'admin';
  }
  if (window.location.pathname.startsWith('/pricing')) {
    return 'pricing';
  }
  if (window.location.pathname.startsWith('/ops')) {
    return 'ops';
  }
  if (window.location.pathname.startsWith('/app')) {
    return 'app';
  }

  const hash = window.location.hash.toLowerCase();
  if (hash.startsWith('#share=')) return 'app';
  if (hash === '#admin') return 'admin';
  if (hash === '#release-gates') return 'release_gates';
  if (hash === '#pricing') return 'pricing';
  if (hash === '#ops') return 'ops';
  if (hash === '#landing') return 'landing';
  if (hash === '#app') return 'app';

  return 'landing';
}

const Root: React.FC = () => {
  const [route, setRoute] = useState<AppRoute>(getInitialRoute);

  useEffect(() => {
    const syncRoute = () => setRoute(getInitialRoute());
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('popstate', syncRoute);
    return () => {
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('popstate', syncRoute);
    };
  }, []);

  const handleNavigate = (newRoute: AppRoute) => {
    setRoute(newRoute);
    if (typeof window !== 'undefined') {
      if (newRoute === 'app') {
        window.localStorage.setItem(VISITED_KEY, '1');
        window.history.pushState({}, '', '/app');
      } else if (newRoute === 'pricing') {
        window.history.pushState({}, '', '/pricing');
      } else if (newRoute === 'ops') {
        window.history.pushState({}, '', '/ops');
      } else if (newRoute === 'admin') {
        window.history.pushState({}, '', '/admin');
      } else if (newRoute === 'release_gates') {
        window.history.pushState({}, '', '/admin/release-gates');
      } else if (newRoute === 'landing') {
        window.history.pushState({}, '', '/');
      }
    }
  };

  if (route === 'pricing') {
    return (
      <PricingPage onBack={() => handleNavigate('landing')} />
    );
  }

  if (route === 'landing') {
      return (
        <LandingPage
          onEnterApp={() => handleNavigate('app')}
          onWatchDemo={() => handleNavigate('app')}
          onOpenPricing={() => handleNavigate('pricing')}
          onOpenOps={FEATURE_FLAGS.SHOW_INTERNAL_OPS_SURFACES ? () => handleNavigate('ops') : undefined}
        />
      );
  }

  if (route === 'download') {
    const jobId = typeof window !== 'undefined'
      ? window.location.pathname.split('/').filter(Boolean)[1] || ''
      : '';
    return (
      <PublicDownloadPage
        jobId={jobId}
        onBackHome={() => handleNavigate('landing')}
      />
    );
  }

  if (route === 'ops') {
    if (!FEATURE_FLAGS.SHOW_INTERNAL_OPS_SURFACES) {
      if (typeof window !== 'undefined' && window.location.pathname.startsWith('/ops')) {
        window.history.replaceState({}, '', '/');
      }
      return (
        <LandingPage
          onEnterApp={() => handleNavigate('app')}
          onWatchDemo={() => handleNavigate('app')}
          onOpenPricing={() => handleNavigate('pricing')}
          onOpenOps={undefined}
        />
      );
    }
    return <ProductOpsDashboard />;
  }

  if (route === 'admin') {
    return <AdminQueueDashboard />;
  }

  if (route === 'release_gates') {
    return <ReleaseGatesDashboard />;
  }

  return (
    <App
      onNavigate={handleNavigate}
    />
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <FlavorProvider>
      <StudioEngineProvider>
        <ViewportProvider>
          <UserTierProvider>
            <Root />
          </UserTierProvider>
        </ViewportProvider>
      </StudioEngineProvider>
    </FlavorProvider>
  </React.StrictMode>
);
