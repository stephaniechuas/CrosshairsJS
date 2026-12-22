/** Deterministic serialization of collector artifacts (sorted keys). Input is collector-owned, already redacted. */
export function serializeArtifact(v: unknown): string {
  return JSON.stringify(sortKeys(v), null, 2);
}

export function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) o[k] = sortKeys(x);
    }
    return o;
  }
  return v;
}
