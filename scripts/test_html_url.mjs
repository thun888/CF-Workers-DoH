// Smoke test for the HTML_URL variable: mock global fetch, then drive worker.fetch() directly.
// Run from repo root:  node scripts/test_html_url.mjs
const WORKER = new URL('../_worker.js', import.meta.url).href;

let calls = [];
globalThis.fetch = async (url) => {
  const u = String(url);
  calls.push(u);
  if (u.includes('/resolve') || u.includes('dns-query')) {
    return new Response(
      JSON.stringify({ Status: 0, Answer: [{ name: 'example.com', type: 1, TTL: 300, data: '93.184.216.34' }] }),
      { headers: { 'content-type': 'application/dns-json' } },
    );
  }
  // Simulate GitHub raw: serves .html as text/plain on purpose (worker must correct it)
  return new Response('<!DOCTYPE html><html><body>MOCK-200.html</body></html>', {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
};

const mod = await import(WORKER);
const worker = mod.default;
const HTML_URL = 'https://raw.githubusercontent.com/thun888/custom-pages/refs/heads/main/v2/200.html';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS ', name); }
  else { fail++; console.log('FAIL ', name, extra); }
}

// T1: root path -> custom page served with corrected text/html content-type
let res = await worker.fetch(new Request('https://test.workers.dev/'), { HTML_URL });
let body = await res.text();
check('T1 root returns custom page (200 + content)', res.status === 200 && body.includes('MOCK-200.html'), `status=${res.status}`);
check('T1 content-type corrected to text/html', (res.headers.get('content-type') || '').startsWith('text/html'), String(res.headers.get('content-type')));

// T2: any other path -> same page, served from in-memory cache (no new upstream fetch)
calls = [];
res = await worker.fetch(new Request('https://test.workers.dev/whatever/path'), { HTML_URL });
body = await res.text();
check('T2 arbitrary path returns custom page', res.status === 200 && body.includes('MOCK-200.html'));
check('T2 cache hit (upstream fetch calls = 0)', calls.length === 0, JSON.stringify(calls));

// T3: DoH endpoint still handled by DOH logic (GET /dns-query without params -> "Bad Request" from DOHRequest)
res = await worker.fetch(new Request('https://test.workers.dev/dns-query'), { HTML_URL });
body = await res.text();
check('T3 /dns-query bypasses custom page', body.includes('Bad Request') && !body.includes('MOCK-200.html'), `status=${res.status} body=${body.slice(0, 60)}`);

// T4: DoH query on the endpoint still works through mocked upstream
calls = [];
res = await worker.fetch(new Request('https://test.workers.dev/dns-query?name=example.com&type=A'), { HTML_URL });
body = await res.text();
check('T4 /dns-query resolves via DoH', calls.some((c) => c.includes('dns-query') || c.includes('/resolve')) && !body.includes('MOCK-200.html'), `calls=${JSON.stringify(calls)} body=${body.slice(0, 80)}`);

// T5: HTML_URL unset -> original behavior (built-in landing page), custom mock content not used
res = await worker.fetch(new Request('https://test.workers.dev/'), {});
body = await res.text();
check('T4b no HTML_URL -> built-in landing page', res.status === 200 && !body.includes('MOCK-200.html') && body.toLowerCase().includes('<!doctype html'));

// T6: cold fetch failure (fresh module, upstream throws) -> 502 JSON error
globalThis.fetch = async () => { throw new Error('network down'); };
const mod2 = await import(WORKER + '?bust=' + Date.now());
res = await mod2.default.fetch(new Request('https://test.workers.dev/'), { HTML_URL });
check('T6 cold failure -> 502', res.status === 502, `status=${res.status}`);

// T7: cache expired + refetch fails -> stale cache fallback (fresh module; first fetch OK, then Date.now shifted past TTL)
let n = 0;
globalThis.fetch = async () => {
  if (++n === 1) return new Response('STALE-OK', { headers: { 'content-type': 'text/plain' } });
  throw new Error('down again');
};
const mod3 = await import(WORKER + '?bust2=' + Date.now());
res = await mod3.default.fetch(new Request('https://test.workers.dev/'), { HTML_URL }); // fetch #1 -> cached "STALE-OK"
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + 10 * 60 * 1000; // pretend TTL expired
res = await mod3.default.fetch(new Request('https://test.workers.dev/'), { HTML_URL }); // refetch fails -> stale fallback
Date.now = realNow;
body = await res.text();
check('T7 expired + failure -> stale cache', res.status === 200 && body.includes('STALE-OK'), `status=${res.status} body=${body.slice(0, 60)}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);