import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { MfeProfilerBoundary } from '@crosshairsjs/react-adapter';
import { Cart } from './Cart';

export function mount(el: HTMLElement) {
  const root = createRoot(el);
  root.render(
    <MfeProfilerBoundary mfe="remote-react">
      <Cart />
    </MfeProfilerBoundary>,
  );
  return () => root.unmount();
}
