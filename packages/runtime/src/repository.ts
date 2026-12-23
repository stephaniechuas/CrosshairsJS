import type { ManifestRepository } from './types.js';

/**
 * The manifest's `repository` field: where an MFE's source lives. Accepts the same shapes as package.json
 * (a URL string, `owner/repo` or `github:owner/repo` shorthand, or `{ url, directory }` for a monorepo).
 * Credentials, queries and fragments are stripped so a manifest shipped next to the bundle never leaks a token.
 */
const SHORTHAND_HOSTS: Record<string, string> = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' };
const URL_FORMS = /^(?:(?:git\+)?https?|git\+ssh|ssh|git):\/\/[^\s/]+\/\S+$|^[\w.-]+@[\w.-]+:\S+$|^(?:github|gitlab|bitbucket):[\w.-]+\/[\w.-]+$|^[\w.-]+\/[\w.-]+$/;

export function parseRepository(input: unknown, err: (e: string) => void = () => undefined): ManifestRepository | undefined {
  if (input === undefined || input === '') return undefined; // '' is the starter manifest's "not filled in yet"
  const raw = typeof input === 'string' ? { url: input } : input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
  if (!raw || typeof raw.url !== 'string') { err('repository must be a URL string or { url, directory }; ignored'); return undefined; }
  let url = raw.url.trim();
  if (!url || url.length > 300 || /[\s\u0000-\u001f]/.test(url) || !URL_FORMS.test(url)) { err('repository.url is not a repository URL; ignored'); return undefined; }
  const m = /^([a-z+]+:\/\/)([^/]*@)?([^/]+)(\/[^?#]*)([?#].*)?$/i.exec(url);
  if (m && (m[2] || m[5])) {
    // Keep ssh's plain user ("git@"), drop anything that could carry a secret.
    const keepUser = /ssh/i.test(m[1]) && m[2] && !m[2].includes(':') ? m[2] : '';
    url = `${m[1]}${keepUser}${m[3]}${m[4]}`;
    if ((m[2] && !keepUser) || m[5]) err('repository.url credentials, query or fragment removed');
  }
  const out: ManifestRepository = { url };
  if (raw.directory !== undefined) {
    const d = typeof raw.directory === 'string' ? raw.directory.trim().replace(/^\.\//, '').replace(/\/+$/, '') : null;
    if (d === null || d.length > 200 || d.startsWith('/') || d.includes('\\') || d.split('/').includes('..') || /[\s\u0000-\u001f]/.test(d)) err('repository.directory must be a relative path inside the repository; ignored');
    else if (d && d !== '.') out.directory = d;
  }
  return out;
}

/** A browsable http(s) link for a parsed repository (pointing at its directory on hosts whose layout is known), or null. */
export function repositoryWebUrl(repo: ManifestRepository | null | undefined): string | null {
  if (!repo?.url) return null;
  let u = repo.url;
  const sh = /^(?:(github|gitlab|bitbucket):)?([\w.-]+\/[\w.-]+)$/.exec(u);
  if (sh) u = `https://${SHORTHAND_HOSTS[sh[1] ?? 'github']}/${sh[2]}`;
  else if (/^[\w.-]+@[\w.-]+:/.test(u)) u = u.replace(/^[\w.-]+@([\w.-]+):\/?/, 'https://$1/');
  else u = u.replace(/^git\+/, '').replace(/^(?:ssh|git):\/\/(?:[^/@]+@)?([^/:]+)(?::\d+)?\//, 'https://$1/');
  if (!/^https?:\/\/[^\s/]+\/\S+$/.test(u)) return null;
  u = u.replace(/\/+$/, '').replace(/\.git$/, '');
  let host: string;
  let path: string;
  try { const p = new URL(u); host = p.hostname.toLowerCase(); path = p.pathname; u = `${p.protocol}//${p.host}${p.pathname}`; } catch { return null; }
  const dir = repo.directory ? '/' + repo.directory.split('/').map(encodeURIComponent).join('/') : '';
  // Bitbucket Server / Data Center clone URLs: /scm/PROJECT/repo -> /projects/PROJECT/repos/repo/browse
  const scm = /^(.*)\/scm\/([^/]+)\/([^/]+)$/.exec(path);
  if (scm) return `${u.slice(0, u.length - path.length)}${scm[1]}/projects/${scm[2]}/repos/${scm[3]}/browse${dir}`;
  if (!dir) return u;
  if (host === 'github.com') return `${u}/tree/HEAD${dir}`;
  if (host === 'gitlab.com') return `${u}/-/tree/HEAD${dir}`;
  if (host === 'bitbucket.org') return `${u}/src/HEAD${dir}`;
  return u; // Unknown host layout: link the repository root; the directory is shown beside it.
}
