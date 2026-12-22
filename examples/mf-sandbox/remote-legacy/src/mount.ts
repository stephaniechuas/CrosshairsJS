/**
 * A third-party remote that does NOT use @crosshairsjs/build-plugin (it is built with the plugin disabled and
 * ships no crosshairs.manifest.json). The platform still observes its writes at seam level, attributes them
 * 'unknown' with cause 'untagged-mfe', and reports the remote as unstamped on the compliance board.
 */
export function mount(el: HTMLElement) {
  const box = document.createElement('div');
  box.setAttribute('data-testid', 'lg-banner');
  box.textContent = 'Legacy promo banner (unstamped remote)';
  const btn = document.createElement('button');
  btn.setAttribute('data-testid', 'lg-write');
  btn.textContent = 'Legacy: write shared prefs';
  btn.onclick = () => {
    const prefs = JSON.parse(localStorage.getItem('shared:prefs') ?? '{}');
    localStorage.setItem('legacy:seen', String(Date.now() % 1000));
    localStorage.setItem('shared:prefs', JSON.stringify({ ...prefs, banner: 'legacy' }));
  };
  box.appendChild(btn);
  el.appendChild(box);
  return () => box.remove();
}
