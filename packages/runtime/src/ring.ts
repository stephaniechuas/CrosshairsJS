/** Fixed-capacity ring buffer (oldest evicted first). */
export class RingBuffer<T> {
  private buf: T[] = [];
  constructor(readonly capacity: number) {}
  /** Total items evicted since creation (or the last clear). */
  evicted = 0;
  /** Pushes `v`; returns the evicted item when the buffer was full. */
  push(v: T): T | undefined {
    this.buf.push(v);
    if (this.buf.length > this.capacity) { this.evicted++; return this.buf.shift(); }
    return undefined;
  }
  toArray(): T[] { return this.buf.slice(); }
  get length(): number { return this.buf.length; }
  clear(): void { this.buf = []; this.evicted = 0; }
  find(pred: (v: T) => boolean): T | undefined { for (let i = this.buf.length - 1; i >= 0; i--) if (pred(this.buf[i])) return this.buf[i]; return undefined; }
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}
