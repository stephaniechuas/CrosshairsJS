import 'zone.js'; // Zone.js arrives with this remote, i.e. after Crosshairs' pre-mount boot.
import '@angular/compiler'; // JIT: sandbox builds Angular without the Angular CLI (see README).
import { provideZoneChangeDetection } from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { provideCrosshairs, crosshairsMount, crosshairsUnmount, runInMfe } from '@crosshairsjs/angular-adapter';
import { CheckoutComponent } from './checkout.component';

export async function mount(el: HTMLElement) {
  const epoch = crosshairsMount('remote-angular');
  const appRef = await createApplication({
    providers: [provideZoneChangeDetection({ eventCoalescing: true }), ...provideCrosshairs({ mfe: 'remote-angular' })],
  });
  const hostEl = document.createElement('ra-checkout');
  el.appendChild(hostEl);
  runInMfe('remote-angular', () => appRef.bootstrap(CheckoutComponent, hostEl), 'CheckoutComponent');
  return () => {
    appRef.destroy();
    hostEl.remove();
    crosshairsUnmount('remote-angular', epoch);
  };
}
