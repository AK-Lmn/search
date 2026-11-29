import { describe, expect, test } from 'bun:test';
import { handle } from '../src/index.js';
import { openSearchXml, SEARCH_LINK, OPENSEARCH_TYPE } from '../src/opensearch.js';

const fakeFetch = async () => new Response('no', { status: 503 });
const deps = { fetch: fakeFetch, cache: null };
const env = { MAPS_ORIGIN: 'https://maps.flisk.si', CHAT_ORIGIN: 'https://chat.flisk.si' };
const get = (path, init, e = env) => handle(new Request(`https://search.flisk.si${path}`, init), e, deps);

describe('OpenSearch descriptor', () => {
  test('/opensearch.xml is served as an OpenSearch description with the search template', async () => {
    const r = await get('/opensearch.xml');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe(OPENSEARCH_TYPE);
    const xml = await r.text();
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/"');
    expect(xml).toContain('<ShortName>flisk search</ShortName>');
    expect(xml).toContain('<Url type="text/html" method="get" template="https://search.flisk.si/?q={searchTerms}"/>');
    expect(xml.trimEnd().endsWith('</OpenSearchDescription>')).toBe(true);
  });

  test('HEAD answers with the headers and no body', async () => {
    const r = await get('/opensearch.xml', { method: 'HEAD' });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe(OPENSEARCH_TYPE);
    expect(await r.text()).toBe('');
  });

  test('the template follows PUBLIC_ORIGIN, so a local or staging copy advertises itself', () => {
    const xml = openSearchXml('http://localhost:8798/');
    expect(xml).toContain('template="http://localhost:8798/?q={searchTerms}"');
    expect(xml).toContain('<moz:SearchForm>http://localhost:8798/</moz:SearchForm>');
  });

  test('the template is a real search: filling it in reaches the results page for that query', async () => {
    const xml = await (await get('/opensearch.xml')).text();
    const template = xml.match(/template="([^"]+)"/)[1];
    const r = await handle(new Request(template.replace('{searchTerms}', encodeURIComponent('ljubljana coffee'))), env, deps);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('ljubljana coffee');
  });
});

describe('pages advertise the descriptor', () => {
  test('the home page links the OpenSearch descriptor', async () => {
    const html = await (await get('/')).text();
    expect(html).toContain(SEARCH_LINK);
  });

  test('a results page links it too', async () => {
    const html = await (await get('/?q=coffee')).text();
    expect(html).toContain(SEARCH_LINK);
  });

  test('the /embed bar on maps.flisk.si does not need it', async () => {
    const html = await (await get('/embed?q=coffee')).text();
    expect(html).not.toContain('rel="search"');
  });
});
