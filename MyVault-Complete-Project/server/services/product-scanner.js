'use strict';

const API_TIMEOUT_MS = 12000;
const IMAGE_LIMIT_BYTES = 8 * 1024 * 1024;
const EMPTY_IDENTIFICATION = {
  name: '', brand: '', category: '', subcategory: '', model: '', sku: '', barcode: '', serial: '', imei: '',
  description: '', color: '', material: '', dimensions: '', weight: '', manufacturer: '', countryOfOrigin: '',
  technicalSpecifications: '', productFeatures: '', visibleText: '', confidence: 0
};

function classifyScanContent(input) {
  const value = String(input ?? '').trim();
  if (!value) return { type: 'empty', value: '' };
  if (/^(?:javascript|data|file|vbscript):/i.test(value)) return { type: 'unsafe-url', value: value.slice(0, 200) };

  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return { type: 'unsafe-url', value: '' };
      const parameters = ['gtin', 'ean', 'upc', 'isbn', 'barcode', 'product_code'];
      let embeddedCode = '';
      for (const key of parameters) {
        const candidate = url.searchParams.get(key);
        if (candidate && /^(?:\d{8}|\d{10}|\d{12}|\d{13}|\d{14}|\d{9}[\dXx])$/.test(candidate.replace(/[ -]/g, ''))) {
          embeddedCode = candidate.replace(/[ -]/g, '');
          break;
        }
      }
      if (!embeddedCode) {
        const candidate = url.pathname.split('/').filter(Boolean).reverse().find(part => /^(?:\d{8}|\d{10}|\d{12}|\d{13}|\d{14}|\d{9}[\dXx])$/.test(part));
        if (candidate) embeddedCode = candidate;
      }
      return {
        type: 'url', value: value.slice(0, 2048),
        destination: { hostname: url.hostname.slice(0, 253), path: url.pathname.slice(0, 500) },
        identifier: embeddedCode || null
      };
    } catch {
      return { type: 'text', value: value.slice(0, 500) };
    }
  }

  const compact = value.replace(/[ -]/g, '');
  if (/^\d{15}$/.test(compact)) return { type: 'imei', value: compact, identifier: null, private: true };
  if (/^\d{9}[\dXx]$/.test(compact)) return { type: 'isbn', value: compact.toUpperCase(), identifier: compact.toUpperCase() };
  if (/^\d{8}$|^\d{12,14}$/.test(compact)) return { type: 'barcode', value: compact, identifier: compact };
  if (/^[a-z0-9][a-z0-9._/-]{2,79}$/i.test(value)) return { type: 'serial', value: value.slice(0, 100), identifier: null, private: true };
  return { type: 'text', value: value.slice(0, 500), identifier: null };
}

function clean(value, max = 1000) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function validImageSignature(bytes, mime) {
  if (!Buffer.isBuffer(bytes)) return false;
  if (mime === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/png') return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/webp') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

function createProductScanner(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const env = options.env || process.env;
  const productCache = new Map();

  async function fetchJson(url, init = {}) {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    let body;
    try { body = await response.json(); } catch { body = {}; }
    return { response, body };
  }

  function upcConfig() {
    const paid = Boolean(env.UPCITEMDB_USER_KEY);
    const base = paid ? 'https://api.upcitemdb.com/prod/v1' : 'https://api.upcitemdb.com/prod/trial';
    const headers = { Accept: 'application/json', 'User-Agent': 'MyVault/1.0 (personal product vault)' };
    if (paid) {
      headers.user_key = env.UPCITEMDB_USER_KEY;
      headers.key_type = env.UPCITEMDB_KEY_TYPE || '3scale';
    }
    return { base, headers };
  }

  function makeSource(provider, url, retrievedAt, confidence = 'medium') {
    return { provider, url, retrievedAt, confidence, verified: false, verification: 'Third-party catalog data; confirm before saving.' };
  }

  function normalizeUPC(item, code, retrievedAt) {
    const sourceUrl = `https://api.upcitemdb.com/prod/${env.UPCITEMDB_USER_KEY ? 'v1' : 'trial'}/lookup?upc=${encodeURIComponent(code)}`;
    return {
      name: clean(item.title, 240), brand: clean(item.brand, 120), category: clean(item.category, 240),
      model: clean(item.model, 120), sku: clean(item.asin, 100), barcode: clean(item.ean || item.gtin || item.upc || code, 100),
      description: clean(item.description, 2000), dimensions: clean(item.dimension, 180), weight: clean(item.weight, 100),
      imageUrl: Array.isArray(item.images) ? clean(item.images.find(x => /^https:\/\//i.test(String(x))) || item.images[0], 1000) : '',
      source: makeSource('UPCitemdb', sourceUrl, retrievedAt)
    };
  }

  function normalizeOpenFoodFacts(body, code, retrievedAt) {
    const item = body.product || {};
    const sourceUrl = `https://world.openfoodfacts.org/product/${encodeURIComponent(code)}`;
    return {
      name: clean(item.product_name || item.product_name_en, 240), brand: clean(item.brands, 120),
      category: clean(item.categories, 240), model: '', sku: '', barcode: clean(body.code || code, 100),
      description: clean(item.generic_name || item.ingredients_text, 2000), dimensions: '', weight: clean(item.quantity, 100),
      imageUrl: clean(item.image_front_url, 1000), manufacturer: clean(item.manufacturing_places || item.origins, 180),
      productFeatures: clean(item.labels, 500), source: makeSource('Open Food Facts', sourceUrl, retrievedAt, 'community')
    };
  }

  async function lookupIdentifier(code, { bypassCache = false } = {}) {
    const classified = classifyScanContent(code);
    const id = classified.identifier;
    if (!['barcode', 'isbn'].includes(classified.type) || !id) {
      return { classification: classified, matches: [], providers: [], retrievedAt: new Date().toISOString(), message: classified.private ? 'Serial numbers and IMEIs are kept private and are not sent to public product catalogs.' : 'This scan is not a public product barcode. You can review and save it manually.' };
    }
    const cacheKey = id.toUpperCase();
    const cached = productCache.get(cacheKey);
    if (!bypassCache && cached && Date.now() - cached.savedAt < 60 * 60 * 1000) return structuredClone(cached.value);

    const retrievedAt = new Date().toISOString();
    const jobs = [];
    const { base, headers } = upcConfig();
    const upcUrl = new URL(`${base}/lookup`);
    upcUrl.searchParams.set('upc', id);
    jobs.push((async () => {
      const { response, body } = await fetchJson(upcUrl.href, { headers });
      if (response.status === 429) return { provider: 'UPCitemdb', status: 'rate-limited', message: 'UPCitemdb lookup limit reached.' };
      if (!response.ok && response.status !== 404) return { provider: 'UPCitemdb', status: 'unavailable', message: `Provider returned HTTP ${response.status}.` };
      const items = Array.isArray(body.items) ? body.items : [];
      return { provider: 'UPCitemdb', status: items.length ? 'matched' : 'not-found', matches: items.slice(0, 5).map(x => normalizeUPC(x, id, retrievedAt)) };
    })().catch(error => ({ provider: 'UPCitemdb', status: 'unavailable', message: error.name === 'TimeoutError' ? 'Lookup timed out.' : 'Provider could not be reached.' })));

    if (/^\d{8,14}$/.test(id)) {
      const fields = 'code,product_name,product_name_en,brands,categories,quantity,generic_name,ingredients_text,image_front_url,manufacturing_places,origins,labels';
      const offUrl = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}`;
      jobs.push((async () => {
        const { response, body } = await fetchJson(offUrl, { headers: { Accept: 'application/json', 'User-Agent': 'MyVault/1.0 (personal product vault)' } });
        if (response.status === 429) return { provider: 'Open Food Facts', status: 'rate-limited', message: 'Open Food Facts lookup limit reached.' };
        if (!response.ok) return { provider: 'Open Food Facts', status: 'unavailable', message: `Provider returned HTTP ${response.status}.` };
        return body.status === 1 && body.product ? { provider: 'Open Food Facts', status: 'matched', matches: [normalizeOpenFoodFacts(body, id, retrievedAt)] } : { provider: 'Open Food Facts', status: 'not-found', matches: [] };
      })().catch(error => ({ provider: 'Open Food Facts', status: 'unavailable', message: error.name === 'TimeoutError' ? 'Lookup timed out.' : 'Provider could not be reached.' })));
    }

    const providers = await Promise.all(jobs);
    const matches = providers.flatMap(x => x.matches || []);
    const value = { classification: classified, matches, providers, retrievedAt, message: matches.length ? '' : 'No public catalog match was found. The scanned value is available for manual review.' };
    productCache.set(cacheKey, { savedAt: Date.now(), value });
    if (productCache.size > 200) productCache.delete(productCache.keys().next().value);
    return structuredClone(value);
  }

  async function searchCatalog(query) {
    const text = clean(query, 160);
    if (!text) return { providers: [], matches: [] };
    const retrievedAt = new Date().toISOString(), jobs = [], { base, headers } = upcConfig();
    const upcUrl = new URL(`${base}/search`); upcUrl.searchParams.set('s', text);
    jobs.push((async () => {
      const { response, body } = await fetchJson(upcUrl.href, { headers });
      if (!response.ok) return { provider: 'UPCitemdb', status: response.status === 429 ? 'rate-limited' : 'unavailable', matches: [] };
      return { provider: 'UPCitemdb', status: body.items?.length ? 'matched' : 'not-found', matches: (body.items || []).slice(0, 5).map(item => normalizeUPC(item, item.ean || item.upc || text, retrievedAt)) };
    })().catch(() => ({ provider: 'UPCitemdb', status: 'unavailable', matches: [] })));

    if (env.GOOGLE_CSE_API_KEY && env.GOOGLE_CSE_ID) jobs.push((async () => {
      const url = new URL('https://customsearch.googleapis.com/customsearch/v1');
      url.searchParams.set('key', env.GOOGLE_CSE_API_KEY); url.searchParams.set('cx', env.GOOGLE_CSE_ID); url.searchParams.set('q', text); url.searchParams.set('num', '5');
      const { response, body } = await fetchJson(url.href, { headers: { Accept: 'application/json' } });
      if (!response.ok) return { provider: 'Google Programmable Search', status: response.status === 429 ? 'rate-limited' : 'unavailable', matches: [] };
      return { provider: 'Google Programmable Search', status: body.items?.length ? 'matched' : 'not-found', matches: (body.items || []).slice(0, 5).map(item => ({ name: clean(item.title, 240), description: clean(item.snippet, 600), source: { provider: 'Google Programmable Search', url: clean(item.link, 1000), retrievedAt, confidence: 'low', verified: false, verification: 'Search result snippet only; inspect the page and confirm the product details.' } })) };
    })().catch(() => ({ provider: 'Google Programmable Search', status: 'unavailable', matches: [] })));

    const providers = await Promise.all(jobs);
    return { providers, matches: providers.flatMap(x => x.matches || []), retrievedAt };
  }

  function visionConfigured() { return Boolean(env.OPENAI_API_KEY); }

  async function identifyPhoto(bytes, mime) {
    if (!visionConfigured()) throw Object.assign(new Error('AI photo identification is not configured. Add OPENAI_API_KEY to the server .env file. Local barcode scanning and OCR still work.'), { status: 503, code: 'VISION_NOT_CONFIGURED' });
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > IMAGE_LIMIT_BYTES) throw Object.assign(new Error('Choose a non-empty JPG, PNG or WebP image under 8 MB.'), { status: 413 });
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime) || !validImageSignature(bytes, mime)) throw Object.assign(new Error('The file contents do not match a supported JPG, PNG or WebP image.'), { status: 415 });

    const schema = {
      type: 'object', additionalProperties: false,
      properties: Object.fromEntries(Object.keys(EMPTY_IDENTIFICATION).map(key => [key, key === 'confidence' ? { type: 'number', minimum: 0, maximum: 1 } : { type: 'string' }])),
      required: Object.keys(EMPTY_IDENTIFICATION)
    };
    const dataUrl = `data:${mime};base64,${bytes.toString('base64')}`;
    const payload = {
      model: env.MYVAULT_VISION_MODEL || 'gpt-4o-mini', store: false, max_output_tokens: 900,
      input: [{ role: 'user', content: [
        { type: 'input_text', text: 'Identify only what can reasonably be observed in this product photo. Read visible labels and model text. Do not infer purchase price/date, seller, warranty, insurance, EMI, or hidden technical specifications. Leave every uncertain field blank. Describe this as a visual suggestion, not verified catalog truth. Return confidence from 0 to 1 for the visual product identification.' },
        { type: 'input_image', image_url: dataUrl, detail: 'high' }
      ] }],
      text: { format: { type: 'json_schema', name: 'myvault_product_identification', strict: true, schema } }
    };
    const response = await fetchImpl('https://api.openai.com/v1/responses', {
      method: 'POST', headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(25000)
    });
    let body;
    try { body = await response.json(); } catch { body = {}; }
    if (!response.ok) throw Object.assign(new Error(response.status === 429 ? 'The AI provider is busy or rate-limited. Retry in a moment, or use local OCR/manual entry.' : `AI photo identification failed (HTTP ${response.status}). You can use local OCR/manual entry.`), { status: response.status === 429 ? 429 : 502 });
    const text = body.output_text || (body.output || []).flatMap(item => item.content || []).find(item => item.type === 'output_text')?.text || '';
    let identification;
    try { identification = JSON.parse(text); } catch { throw Object.assign(new Error('AI identification returned unreadable data. Use OCR or enter the product manually.'), { status: 502 }); }
    if (!identification || typeof identification !== 'object' || Array.isArray(identification)) throw Object.assign(new Error('AI identification returned an invalid product record. Use OCR or enter the product manually.'), { status: 502 });
    identification = Object.fromEntries(Object.keys(EMPTY_IDENTIFICATION).map(key => [key, key === 'confidence' ? Math.max(0, Math.min(1, Number(identification[key]) || 0)) : clean(identification[key], key === 'technicalSpecifications' || key === 'productFeatures' || key === 'visibleText' ? 2000 : 500)]));
    const query = [identification.brand, identification.name, identification.model].filter(Boolean).join(' ');
    const catalog = query ? await searchCatalog(query) : { providers: [], matches: [], retrievedAt: new Date().toISOString() };
    return {
      identification, retrievedAt: new Date().toISOString(),
      source: { provider: `OpenAI Vision (${env.MYVAULT_VISION_MODEL || 'gpt-4o-mini'})`, url: 'https://platform.openai.com/docs/guides/images-vision', retrievedAt: new Date().toISOString(), confidence: identification.confidence, verified: false, verification: 'AI visual suggestion; confirm every field before saving.' },
      catalog
    };
  }

  return { classifyScanContent, lookupIdentifier, searchCatalog, identifyPhoto, visionConfigured };
}

module.exports = { createProductScanner, classifyScanContent, IMAGE_LIMIT_BYTES };
