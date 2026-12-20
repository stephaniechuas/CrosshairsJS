import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { MfeProfilerBoundary } from '@crosshairsjs/react-adapter';
import { Wishlist } from './Wishlist';

export function mount(el: HTMLElement) {
  const root = createRoot(el);
  root.render(
    <MfeProfilerBoundary mfe="remote-wishlist">
      <Wishlist />
    </MfeProfilerBoundary>,
  );
  return () => root.unmount();
}
