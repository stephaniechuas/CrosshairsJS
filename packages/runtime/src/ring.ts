/** Fixed-capacity FIFO ring buffer (oldest evicted first). O(1) push; no array shifting on the hot path. */
export class RingBuffer<T> {
  private buf: Array<T | undefined>;
  private head = 0; // index of the oldest item
  private size = 0;
  constructor(readonly capacity: number) { this.buf = new Array(capacity); }
  /** Total items evicted since creation (or the last clear). */
  evicted = 0;
  /** Pushes `v`; returns the evicted item when the buffer was full. */
  push(v: T): T | undefined {
    if (this.size < this.capacity) { this.buf[(this.head + this.size) % this.capacity] = v; this.size++; return undefined; }
    const old = this.buf[this.head];
    this.buf[this.head] = v;
    this.head = (this.head + 1) % this.capacity;
    this.evicted++;
    return old;
  }
  toArray(): T[] { const out: T[] = new Array(this.size); for (let i = 0; i < this.size; i++) out[i] = this.buf[(this.head + i) % this.capacity] as T; return out; }
  get length(): number { return this.size; }
  clear(): void { this.buf = new Array(this.capacity); this.head = 0; this.size = 0; this.evicted = 0; }
  /** Newest match first. */
  find(pred: (v: T) => boolean): T | undefined {
    for (let i = this.size - 1; i >= 0; i--) { const v = this.buf[(this.head + i) % this.capacity] as T; if (pred(v)) return v; }
    return undefined;
  }
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}
