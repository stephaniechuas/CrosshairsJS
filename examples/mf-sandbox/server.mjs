import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crosshairsDevMiddleware } from '@crosshairsjs/dev-middleware';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, process.env.OUT_DIR ?? 'dist-on');
const artifactDir = resolve(here, process.env.CROSSHAIRS_DIR ?? '.crosshairs');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' };
const middleware = crosshairsDevMiddleware({ dir: artifactDir });

async function serveFile(res, root, urlPath) {
  const p = resolve(root, '.' + decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath));
  if (!p.startsWith(root)) { res.statusCode = 403; return res.end(); }
  try {
    const st = await stat(p);
    if (!st.isFile()) throw new Error('not file');
    res.setHeader('content-type', TYPES[extname(p)] ?? 'application/octet-stream');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('cache-control', 'no-store');
    res.end(await readFile(p));
  } catch { res.setHeader('access-control-allow-origin', '*'); res.statusCode = 404; res.end('not found'); }
}

const sites = [
  { port: 4100, root: join(outDir, 'host'), extra: true },
  { port: 4101, root: join(outDir, 'remote-react') },
  { port: 4102, root: join(outDir, 'remote-angular') },
  { port: 4103, root: join(here, 'frame') },
  { port: 4104, root: join(here, 'frame') },
  { port: 4105, root: join(outDir, 'remote-wishlist') },
  { port: 4106, root: join(outDir, 'remote-legacy') },
];

export async function start() {
  const servers = [];
  for (const s of sites) {
    const srv = createServer(async (req, res) => {
      const url = (req.url ?? '/').split('?')[0];
      if (s.extra) {
        if (url.startsWith('/__crosshairs/')) return middleware(req, res, () => { res.statusCode = 404; res.end(); });
        if (url === '/api/prefs') { res.setHeader('content-type', 'application/json'); return res.end('{"currency":"SGD"}'); }
        // Remote kill-switch flag polled once after boot. CROSSHAIRS_KILL=1 flips it without rebuilding anything.
        if (url === '/crosshairs-flag.json') { res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'no-store'); return res.end(JSON.stringify(process.env.CROSSHAIRS_KILL === '1' ? { disabled: true, reason: 'CROSSHAIRS_KILL=1 on the sandbox server' } : { disabled: false })); }
      }
      return serveFile(res, s.root, url);
    });
    await new Promise((r) => srv.listen(s.port, r));
    servers.push(srv);
  }
  return servers;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  start().then(() => console.log(`sandbox serving ${outDir} on :4100-:4106`));
}
