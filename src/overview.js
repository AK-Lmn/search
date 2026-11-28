// The AI overview at the top of the results page: the model reads the same web results and places the page shows and
// writes a short answer that cites them as [1], [2]. It streams to the page as Server-Sent Events:
//   event: step     {"text": "Searching the web"}          what it is doing now (the page shows a "thinking" list)
//   event: sources  [{"n":1,"title","url","host","kind"}]   what it may cite
//   event: delta    {"t": "..."}                           the next piece of the answer
//   event: done     {}                                     finished
//   event: error    {"message": "..."}                     no overview this time (the results are still there)
// The model runs on Workers AI (the AI binding): no key. A finished overview is kept 6 hours in the Cache API, so a
// repeated search costs no model call. The free allowance is shared with the account's other Workers (chat.flisk.si).
import { searchWeb, cleanQuery } from './web.js';
import { searchPlaces } from './places.js';

export const OVERVIEW_MODEL = '@cf/mistralai/mistral-small-3.1-24b-instruct';
const CACHE_SECONDS = 6 * 3600;
const MAX_TOKENS = 450;

const host = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

export const SYSTEM = `You write the short AI overview shown above search results, like a search engine does.
Rules:
- Use ONLY the numbered sources. Never invent facts, numbers, prices, dates or opening hours.
- Cite the source after each fact as [1] or [2][3], using the source numbers.
- Answer in the same language as the query.
- Start with the answer itself in 1-2 sentences, no preamble, no heading. Bold the key name or answer once with **bold**.
- Then, only if useful, up to 4 short bullet points starting with "- ".
- At most 120 words in total.
- If the sources do not answer the query, say so in one sentence.`;

export function buildPrompt(q, web, places) {
  const sources = [
    ...web.map((r) => ({ title: r.title, url: r.url, host: host(r.url), kind: 'web', text: r.snippet })),
    ...places.slice(0, 3).map((p) => ({ title: p.name, url: '', host: 'maps.flisk.si', kind: 'place', text: [p.kind, p.address].filter(Boolean).join(', '), place: p })),
  ].map((s, i) => ({ n: i + 1, ...s }));
  const list = sources.map((s) => `[${s.n}] ${s.title}${s.kind === 'place' ? ' (a place on the map)' : ''}\n${s.kind === 'web' ? `${s.url}\n` : ''}${s.text}`).join('\n\n');
  return { sources, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `Query: ${q}\n\nSources:\n${list}` }] };
}

// Workers AI streams "data: {...}" lines: {"response":"tok"} on most models, OpenAI-style choices on some.
export function pieceOf(line) {
  const m = /^data:\s*(.*)$/.exec(line.trim());
  if (!m || m[1] === '[DONE]') return '';
  try {
    const j = JSON.parse(m[1]);
    return String(j.response ?? j.choices?.[0]?.delta?.content ?? j.choices?.[0]?.text ?? '');
  } catch {
    return '';
  }
}

const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const cacheKey = (q) => new Request(`https://search.flisk.si/cache/overview/v1?q=${encodeURIComponent(q.toLowerCase())}`);

export function overviewResponse(query, env = {}, { fetch = globalThis.fetch, cache = globalThis.caches?.default, waitUntil = () => {} } = {}) {
  const q = cleanQuery(query);
  const enc = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const w = writable.getWriter();
  const send = (name, data) => w.write(enc.encode(event(name, data))).catch(() => {});

  const work = (async () => {
    try {
      if (!q) return send('error', { message: 'Type something to search for.' });
      const hit = await cache?.match(cacheKey(q)).catch(() => null);
      if (hit) {
        const saved = await hit.json();
        await send('sources', saved.sources);
        await send('delta', { t: saved.text });
        return send('done', { cached: true });
      }
      if (!env.AI?.run) return send('error', { message: 'The AI overview is not available here.' });
      await send('step', { text: 'Searching the web' });
      const [webR, places] = await Promise.all([searchWeb(q, { fetch, cache }).catch(() => ({})), searchPlaces(q, { fetch, cache }).catch(() => [])]);
      const web = webR.results || [];
      if (!web.length && !places.length) return send('error', { message: 'Nothing to base an overview on.' });
      const { sources, messages } = buildPrompt(q, web, places);
      await send('step', { text: `Reading ${sources.length} source${sources.length === 1 ? '' : 's'}` });
      await send('sources', sources.map(({ text, place, ...s }) => ({ ...s, ...(place ? { lat: place.lat, lon: place.lon } : {}) })));
      await send('step', { text: 'Writing the overview' });
      const stream = await env.AI.run(env.OVERVIEW_MODEL || OVERVIEW_MODEL, { messages, stream: true, max_tokens: MAX_TOKENS, temperature: 0.2 });
      let text = '';
      let buf = '';
      const reader = stream.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
          const t = pieceOf(line);
          if (t) {
            text += t;
            await send('delta', { t });
          }
        }
      }
      if (buf) {
        const t = pieceOf(buf);
        if (t) {
          text += t;
          await send('delta', { t });
        }
      }
      if (!text.trim()) return send('error', { message: 'The AI overview did not come this time.' });
      await send('done', {});
      const keep = { sources: sources.map(({ text: _t, place, ...s }) => ({ ...s, ...(place ? { lat: place.lat, lon: place.lon } : {}) })), text };
      await cache?.put(cacheKey(q), new Response(JSON.stringify(keep), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${CACHE_SECONDS}` } })).catch(() => {});
    } catch {
      await send('error', { message: 'The AI overview did not come this time.' });
    } finally {
      await w.close().catch(() => {});
    }
  })();
  waitUntil(work);
  return new Response(readable, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}
