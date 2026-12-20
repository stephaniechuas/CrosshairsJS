import { Component, NgZone, ViewEncapsulation, inject, type OnDestroy, type OnInit } from '@angular/core';

interface Prefs { currency?: { code: string; symbol: string } | string; locale?: string }

@Component({
  selector: 'ra-checkout',
  standalone: true,
  encapsulation: ViewEncapsulation.None,
  // Global `button` rule on purpose: selector bleed into other MFEs. --ra-accent is declared; --brand-color is not.
  styles: [`:root { --ra-accent: #0a7d32; } button { border-radius: 0; } .ra-checkout { border: 2px solid var(--ra-accent); padding: 8px; }`],
  template: `
    <div class="ra-checkout" data-testid="ra-checkout">
      <strong>Checkout</strong> total: <span data-testid="ra-total">{{ total }}</span>
      <button data-testid="ra-pay" (click)="pay()">Pay (timer)</button>
      <button data-testid="ra-pay-zone" (click)="payInZone()">Pay (in zone)</button>
      <button data-testid="ra-reset-prefs" (click)="resetPrefs()">Reset prefs</button>
    </div>`,
})
export class CheckoutComponent implements OnInit, OnDestroy {
  total = '—';
  private zone = inject(NgZone);
  private onPing = (e: Event) => {
    const hop = (e as CustomEvent).detail?.hop ?? 0;
    if (hop < 3) window.dispatchEvent(new CustomEvent('crosshairs-demo:pong', { detail: { hop } }));
  };

  ngOnInit(): void {
    if (!localStorage.getItem('shared:prefs')) this.resetPrefs();
    window.addEventListener('crosshairs-demo:ping', this.onPing);
  }

  ngOnDestroy(): void { window.removeEventListener('crosshairs-demo:ping', this.onPing); }

  resetPrefs(): void {
    localStorage.setItem('shared:prefs', JSON.stringify({ currency: { code: 'SGD', symbol: 'S$' }, locale: 'en-SG' }));
  }

  /** Runs the total outside Angular's zone: a failure is an uncaught exception (pageerror). */
  pay(): void {
    this.zone.runOutsideAngular(() => setTimeout(() => this.computeTotal(), 0));
  }

  /** Inside the zone: Angular's ErrorHandler (Crosshairs adapter) receives the failure. */
  payInZone(): void {
    this.computeTotal();
  }

  computeTotal(): void {
    const prefs = JSON.parse(localStorage.getItem('shared:prefs') ?? '{}') as Prefs;
    const currency = prefs.currency as { code: string; symbol: string };
    // Breaks when another MFE replaced the currency object with a string.
    this.total = `${currency.symbol.toUpperCase()} 42.00`;
  }
}
