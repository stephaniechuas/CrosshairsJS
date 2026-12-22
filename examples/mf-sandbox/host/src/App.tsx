import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { MfeProfilerBoundary, registerReactAdapter } from '@crosshairsjs/react-adapter';
import { loadRemoteModule, type RemoteKey } from './remotes';
import './host.css';

type Route = 'home' | 'react' | 'angular' | 'wishlist' | 'both' | 'legacy';
const routeFromHash = (): Route => (location.hash.replace('#/', '') as Route) || 'home';

function RemoteSlot({ name }: { name: RemoteKey }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [status, setStatus] = React.useState('loading');
  React.useEffect(() => {
    let cleanup: (() => void) | null = null;
    let cancelled = false;
    loadRemoteModule(name)
      .then((mod) => mod.mount(ref.current!))
      .then((dispose) => { if (cancelled) dispose(); else { cleanup = dispose; setStatus('mounted'); } })
      .catch((e) => setStatus(`error: ${e.message}`));
    return () => { cancelled = true; cleanup?.(); };
  }, [name]);
  return (
    <section className="host-slot" data-testid={`slot-${name}`} data-status={status}>
      <div ref={ref} />
    </section>
  );
}

function Shell() {
  const [route, setRoute] = React.useState<Route>(routeFromHash());
  React.useEffect(() => {
    const on = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', on);
    (window as any).__SHARED_THEME__ = 'light';
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const go = (r: Route) => { location.hash = `#/${r}`; };
  const unrelatedCrash = () => {
    setTimeout(() => { throw new TypeError('host analytics widget failed (unrelated to shared state)'); }, 0);
  };
  // Logout: drain Crosshairs before auth is cleared, then clear it (the drain never blocks longer than 1.5 s).
  const logout = async () => {
    if (__CROSSHAIRS_ENABLED__) await (window as any).__CROSSHAIRS__?.logout?.();
    localStorage.removeItem('authToken');
    sessionStorage.removeItem('session_id');
    setLoggedOut(true);
  };
  const [loggedOut, setLoggedOut] = React.useState(false);
  const openFrames = () => {
    for (const [id, origin] of [['frame-ok', __SANDBOX_URLS__.frame], ['frame-evil', __SANDBOX_URLS__.frameEvil]]) {
      const f = document.createElement('iframe');
      f.id = id; f.src = `${origin}/frame.html?parent=${encodeURIComponent(location.origin)}`;
      f.style.width = '10px'; f.style.height = '10px';
      document.body.appendChild(f);
    }
  };
  return (
    <div className="host-shell">
      <h1 style={{ color: 'var(--brand-color)' }}>CrosshairsJS sandbox</h1>
      <nav className="host-nav">
        <button data-testid="nav-home" onClick={() => go('home')}>Home</button>
        <button data-testid="nav-react" onClick={() => go('react')}>Cart (React, MF1)</button>
        <button data-testid="nav-angular" onClick={() => go('angular')}>Checkout (Angular, MF1)</button>
        <button data-testid="nav-wishlist" onClick={() => go('wishlist')}>Wishlist (React, MF2)</button>
        <button data-testid="nav-both" onClick={() => go('both')}>Both</button>
        <button data-testid="host-unrelated-crash" onClick={unrelatedCrash}>Unrelated crash</button>
        <button data-testid="host-open-frames" onClick={openFrames}>Open frames</button>
        <button data-testid="nav-legacy" onClick={() => go('legacy')}>Legacy (unstamped)</button>
        <button data-testid="host-logout" onClick={logout}>Log out</button>
      </nav>
      <p data-testid="route">route: {route}{loggedOut ? ' · logged out' : ''}</p>
      {(route === 'react' || route === 'both') && <RemoteSlot name="remote-react" />}
      {(route === 'angular' || route === 'both') && <RemoteSlot name="remote-angular" />}
      {(route === 'wishlist' || route === 'both') && <RemoteSlot name="remote-wishlist" />}
      {route === 'legacy' && <RemoteSlot name="remote-legacy" />}
    </div>
  );
}

export function mountApp(el: HTMLElement) {
  registerReactAdapter();
  createRoot(el).render(
    <MfeProfilerBoundary mfe="host">
      <Shell />
    </MfeProfilerBoundary>,
  );
}
