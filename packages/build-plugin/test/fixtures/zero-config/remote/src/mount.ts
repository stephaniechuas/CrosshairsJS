export function mount(el: HTMLElement): () => void {
  el.textContent = 'zero-config remote';
  return () => { el.textContent = ''; };
}
