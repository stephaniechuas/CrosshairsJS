import { describe, it, expect } from 'vitest';
import { tokenize, isSensitiveKey, sanitize, previewValue, boundedStringify, MAX_PREVIEW, REDACTED } from '../src/redact.js';

describe('token-aware secret matcher', () => {
  it('feat-0007:input splits on ::, ., _, - and camelCase', () => {
    expect(tokenize('storage::local::userAuthToken')).toEqual(['storage', 'local', 'user', 'auth', 'token']);
    expect(tokenize('api-key.v2_value')).toEqual(['api', 'key', 'v2', 'value']);
    expect(tokenize('XSRFToken')).toEqual(['xsrf', 'token']);
  });
  it.each(['token', 'authToken', 'session_id', 'sessionId', 'api_key', 'apiKey', 'apikey', 'x-csrf', 'client_secret', 'privateKey', 'jwt', 'bearer', 'sid', 'oauthState', 'storage::local::refresh_token', 'win::__AUTH_TOKEN__', 'access-key', 'pwd'])(
    'feat-0007:happy flags %s', (k) => expect(isSensitiveKey(k)).toBe(true));
  it.each(['author', 'author_name', 'authorName', 'cookie_banner_dismissed', 'cookie_consent', 'cart', 'theme', 'session', 'keyboard', 'apiVersion', 'tokenizer_lang'])(
    'feat-0007:input does not flag %s', (k) => expect(isSensitiveKey(k)).toBe(false));
});

describe('bounded sanitizer (no unrestricted JSON.stringify)', () => {
  it('feat-0007:input limits depth to 2 and fields to 10', () => {
    const deep = { a: { b: { c: { d: 1 } } } };
    expect(sanitize(deep)).toEqual({ a: { b: '[Object]' } });
    const wide = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`k${i}`, i]));
    const s = sanitize(wide) as Record<string, unknown>;
    expect(Object.keys(s)).toHaveLength(11);
    expect(s['…']).toBe('+5');
  });
  it('feat-0007:happy redacts sensitive keys at any level and scrubs credential-looking values', () => {
    const v = sanitize({ user: 'ana', password: 'hunter2', nested: { apiKey: 'x', note: 'Bearer abcdefghijklmnop' } }) as any;
    expect(v.password).toBe(REDACTED);
    expect(v.nested.apiKey).toBe(REDACTED);
    expect(v.nested.note).toBe(`Bearer ${REDACTED}`);
  });
  it('feat-0007:input handles cycles, DOM-ish nodes and functions', () => {
    const o: any = { name: 'x' }; o.self = o;
    expect(sanitize(o)).toEqual({ name: 'x', self: '[Circular]' });
    expect(sanitize({ el: { nodeType: 1, nodeName: 'DIV' } })).toEqual({ el: '[Node DIV]' });
  });
  it('feat-0007:input caps previews at 120 chars and parses JSON strings before redacting', () => {
    expect(previewValue('note', 'x'.repeat(500)).length).toBe(MAX_PREVIEW);
    const p = previewValue('prefs', JSON.stringify({ theme: 'dark', authToken: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig' }));
    expect(p).toContain('"theme":"dark"');
    expect(p).not.toContain('eyJ');
    expect(previewValue('storage::local::refresh_token', 'anything')).toBe(REDACTED);
    expect(boundedStringify({ a: [1, 2, 3] })).toBe('{"a":[1,2,3]}');
  });
});
