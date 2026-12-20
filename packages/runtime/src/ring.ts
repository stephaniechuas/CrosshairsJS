/** Fixed-capacity ring buffer (oldest evicted first). */
export class RingBuffer<T> {
  private buf: T[] = [];
  constructor(readonly capacity: number) {}
  push(v: T): void {
    this.buf.push(v);
    if (this.buf.length > this.capacity) this.buf.splice(0, this.buf.length - this.capacity);
  }
  toArray(): T[] { return this.buf.slice(); }
  get length(): number { return this.buf.length; }
  clear(): void { this.buf = []; }
  find(pred: (v: T) => boolean): T | undefined { for (let i = this.buf.length - 1; i >= 0; i--) if (pred(this.buf[i])) return this.buf[i]; return undefined; }
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}
