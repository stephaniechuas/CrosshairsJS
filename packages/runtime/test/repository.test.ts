// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { boot, parseRepository, repositoryWebUrl, validateManifest, getCrosshairs } from '@crosshairsjs/runtime';

afterEach(() => getCrosshairs()?.reset());

describe('manifest repository', () => {
  it('accepts package.json shapes and strips credentials, queries and fragments', () => {
    const errs: string[] = [];
    const e = (x: string) => errs.push(x);
    expect(parseRepository('https://github.com/acme/cart.git', e)).toEqual({ url: 'https://github.com/acme/cart.git' });
    expect(parseRepository({ url: 'git@bitbucket.acme.internal:cart/web.git', directory: './apps/cart/' }, e)).toEqual({ url: 'git@bitbucket.acme.internal:cart/web.git', directory: 'apps/cart' });
    expect(parseRepository('github:acme/cart', e)).toEqual({ url: 'github:acme/cart' });
    expect(errs).toEqual([]);
    expect(parseRepository('https://bot:s3cret@git.acme.internal/scm/CART/web.git?private_token=abc#x', e)).toEqual({ url: 'https://git.acme.internal/scm/CART/web.git' });
    expect(parseRepository('ssh://git@git.acme.internal:7999/cart/web.git', e)).toEqual({ url: 'ssh://git@git.acme.internal:7999/cart/web.git' });
    expect(errs).toEqual(['repository.url credentials, query or fragment removed']);
  });

  it('rejects what is not a repository URL or a safe directory, without rejecting the manifest', () => {
    const errs: string[] = [];
    expect(parseRepository('javascript:alert(1)', (x) => errs.push(x))).toBeUndefined();
    expect(parseRepository(42, (x) => errs.push(x))).toBeUndefined();
    expect(parseRepository({ url: 'https://github.com/acme/cart', directory: '../secrets' }, (x) => errs.push(x))).toEqual({ url: 'https://github.com/acme/cart' });
    expect(errs).toHaveLength(3);
    const m = validateManifest({ mfe: 'cart', ownerTeam: 't', repository: 'data:text/html,x' }, () => undefined);
    expect(m).toEqual({ mfe: 'cart', ownerTeam: 't' });
  });

  it('builds a browsable link, pointing at the MFE folder on hosts whose layout is known', () => {
    expect(repositoryWebUrl({ url: 'git+https://github.com/acme/web.git', directory: 'apps/cart' })).toBe('https://github.com/acme/web/tree/HEAD/apps/cart');
    expect(repositoryWebUrl({ url: 'git@gitlab.com:acme/web.git', directory: 'apps/cart' })).toBe('https://gitlab.com/acme/web/-/tree/HEAD/apps/cart');
    expect(repositoryWebUrl({ url: 'acme/cart' })).toBe('https://github.com/acme/cart');
    expect(repositoryWebUrl({ url: 'bitbucket:acme/cart', directory: 'src' })).toBe('https://bitbucket.org/acme/cart/src/HEAD/src');
    expect(repositoryWebUrl({ url: 'https://git.acme.internal/scm/CART/web.git', directory: 'apps/cart' })).toBe('https://git.acme.internal/projects/CART/repos/web/browse/apps/cart');
    expect(repositoryWebUrl({ url: 'ssh://git@git.acme.internal:7999/scm/cart/web.git' })).toBe('https://git.acme.internal/projects/cart/repos/web/browse');
    expect(repositoryWebUrl({ url: 'https://code.acme.internal/cart/web', directory: 'apps/cart' })).toBe('https://code.acme.internal/cart/web');
    expect(repositoryWebUrl(undefined)).toBeNull();
  });

  it('the runtime keeps the repository from each registered manifest in its contracts registry', () => {
    const cx = boot({ env: 'sit', enabled: true, console: false, manifests: [
      { mfe: 'cart', ownerTeam: 'team-cart', repository: { url: 'https://github.com/acme/web', directory: 'apps/cart' } },
      { mfe: 'search', ownerTeam: 'team-search' },
    ] })!;
    const reg = cx.snapshot().registries as any;
    expect(reg.contracts.manifests.map((m: any) => [m.mfe, m.repository])).toEqual([
      ['cart', { url: 'https://github.com/acme/web', directory: 'apps/cart' }],
      ['search', null],
    ]);
  });
});
