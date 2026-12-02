/* MyVault scanner: browser-local decoding, optional server-side catalog and vision providers, editable review. */
(() => {
  'use strict';
  const ctx = window.MyVaultScannerContext;
  if (!ctx) return;
  const esc = value => ctx.escape(value ?? '');
  const MAX_IMAGE = 8 * 1024 * 1024;
  const MAX_DOCUMENT = 12 * 1024 * 1024;
  const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
  const documentTypes = ['application/pdf', ...imageTypes];
  const requestedFormats = ['ean_8', 'ean_13', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code', 'data_matrix'];
  let activeTab = 'code', scannerState = { value: '', format: '', classification: null }, candidates = [], pendingPhoto = null, photoUrl = '', stream = null, detector = null, scanControls = null, scanTimer = 0, scanBusy = false, activeScan = 0, scannerStatus = null;

  const style = document.createElement('style');
  style.textContent = `
  .scan-status-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:-5px 0 13px}.scan-status-chip{display:inline-flex;align-items:center;gap:6px;border-radius:20px;padding:6px 9px;font-size:9px;font-weight:700;background:#eaf7f0;color:#168b67}.scan-status-chip.offline{background:#fff3e6;color:#a66b17}.scan-status-chip.ai-off{background:#fff3e6;color:#a66b17}.scan-options{display:flex;gap:8px;flex-wrap:wrap}.scan-video{display:block;width:100%;max-height:360px;object-fit:cover;border-radius:12px;background:#101a2b;margin:12px 0}.scan-code-output{margin-top:14px}.scan-match{display:grid;grid-template-columns:auto 1fr auto;gap:12px;align-items:center;border-top:1px solid var(--line);padding:12px 0}.scan-match h4{font-size:11px;margin:0 0 4px}.scan-match p,.scan-match small{margin:3px 0;color:var(--muted);font-size:9px;line-height:1.5}.scan-photo-preview{max-width:100%;max-height:230px;object-fit:contain;border-radius:10px;margin:10px 0;background:var(--canvas)}.scan-review-modal{max-height:90vh;overflow:auto;width:min(760px,94vw)}.scan-review-modal details{border:1px solid var(--line);border-radius:10px;padding:11px 13px;margin:11px 0;background:var(--paper)}.scan-review-modal summary{cursor:pointer;font-size:11px;font-weight:700;color:var(--ink)}.scan-review-modal .form-grid{margin-top:12px}.scan-review-modal .field-hint{display:block}.scan-provenance{display:grid;gap:6px;margin-top:10px}.scan-source{display:flex;gap:9px;align-items:flex-start;padding:9px;border:1px solid var(--line);border-radius:8px;font-size:9px}.scan-source small{display:block;color:var(--muted);margin-top:3px;line-height:1.5}.scan-ai-consent{display:flex;gap:8px;align-items:flex-start;margin:11px 0;color:var(--muted);font-size:9px;line-height:1.5}.scan-ai-consent input{margin-top:1px;accent-color:var(--blue)}.scan-photo-actions{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}.scan-warning{padding:11px;border-radius:9px;background:#fff7e8;color:#835b1f;font-size:9px;line-height:1.6}.dark .scan-warning{background:#44351d;color:#f2d398}.scan-duplicate{display:flex;align-items:center;gap:9px;padding:10px;border:1px solid #f2d0d0;background:#fff6f6;border-radius:9px;color:#873f45;font-size:10px}.dark .scan-duplicate{background:#3b2832;color:#ffbdc2}@media(max-width:760px){.scan-match{grid-template-columns:auto 1fr}.scan-match>button{grid-column:2}.scan-review-modal{padding:15px!important}.scan-review-modal details{padding:9px}}`;
  style.textContent += '.scan-video[hidden]{display:none!important}';
  document.head.append(style);
  ctx.setNavLabel('AI Product Scanner');

  function badge(text, kind = '') { return `<span class="scan-status-chip ${kind}">${esc(text)}</span>`; }
  function scannerPage() {
    const online = navigator.onLine;
    return `<div class="upgrade-hero"><div class="eyebrow">UNIVERSAL PRODUCT SCANNER</div><h2>Scan, verify, and add to your vault.</h2><p>Decode codes on this device, look up public catalog data, or request AI photo identification. Review and edit every value before saving.</p><span class="hero-chip">Offline decoding · Catalog search · AI photo recognition</span></div>
      <div class="scan-status-row"><span id="scan-connectivity">${badge(online ? 'Internet available' : 'Offline · local scanning', online ? '' : 'offline')}</span><span id="scan-vision-status">${badge('Checking vision setup…', 'ai-off')}</span><span id="scan-provider-status">${badge('UPCitemdb · Open Food Facts')}</span></div>
      <section class="card panel"><div class="feature-tabs"><button class="feature-tab ${activeTab === 'code' ? 'on' : ''}" id="tab-code" onclick="switchProductScan('code')">▦ &nbsp; Barcode / QR</button><button class="feature-tab ${activeTab === 'photo' ? 'on' : ''}" id="tab-photo" onclick="switchProductScan('photo')">▧ &nbsp; Product photo</button></div>
      <div id="product-scan-code" class="${activeTab === 'code' ? '' : 'hidden'}"><div class="panel-head"><div><div class="panel-title">Scan a barcode or QR code</div><div class="panel-subtitle">EAN-8/13 · UPC-A/E · Code 128/39 · QR · Data Matrix where the device supports it</div></div><button class="feature-btn primary" onclick="startProductCamera()">◎ Start camera</button></div>
      <video id="product-video" playsinline muted class="scan-video" hidden></video><div id="camera-message" class="field-hint" aria-live="polite"></div>
      <div class="scan-options"><button class="feature-btn" onclick="stopProductCamera()">Stop camera</button><label class="feature-btn" style="cursor:pointer">Upload code image<input type="file" accept="image/*" onchange="scanProductImage(this.files[0])" hidden></label></div>
      <div class="form-grid" style="margin-top:14px"><div class="field"><label>MANUAL VALUE</label><input id="manual-code" autocomplete="off" placeholder="Barcode, QR value, serial or IMEI" onkeydown="if(event.key==='Enter'){event.preventDefault();lookupProductCode(this.value)}"></div><div class="field" style="align-self:end"><button type="button" class="feature-btn primary" onclick="lookupProductCode(document.getElementById('manual-code').value)">Decode & look up</button></div></div>
      <div class="form-grid" style="margin-top:6px"><div class="field"><label>SEARCH BY PRODUCT NAME / MODEL</label><input id="product-search-query" placeholder="e.g. Sony WH-1000XM5" onkeydown="if(event.key==='Enter'){event.preventDefault();searchScannerCatalog(this.value)}"></div><div class="field" style="align-self:end"><button type="button" class="feature-btn" onclick="searchScannerCatalog(document.getElementById('product-search-query').value)">Search catalogs</button></div></div><div id="product-search-result" aria-live="polite"></div>
      <p class="field-hint">Codes are decoded locally when supported. Public catalog search receives only a UPC, EAN, or ISBN. Serial numbers and IMEIs stay private. QR URLs are inspected for product codes and are never opened automatically.</p><div id="product-scan-result" class="scan-code-output" aria-live="polite"></div></div>
      <div id="product-scan-photo" class="${activeTab === 'photo' ? '' : 'hidden'}"><div class="panel-head"><div><div class="panel-title">Identify a product photo</div><div class="panel-subtitle">AI can suggest visible brand, model, category and label text; confirm uncertain results.</div></div></div>
      <div class="scanner-zone"><div class="scan-glyph">📷</div><h3>Choose a clear product photo or label</h3><p>JPG, PNG or WebP · maximum 8 MB · kept in your vault only when you save</p><label class="feature-btn primary" style="display:inline-flex;cursor:pointer">Choose or capture product photo<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onchange="scanProductPhoto(this.files[0])" hidden></label><div id="product-photo-preview"></div></div>
      <label class="scan-ai-consent"><input id="ai-photo-consent" type="checkbox"><span>I agree to send this image to the configured AI provider for identification. MyVault sends the image only after I choose “Identify with AI”; the provider key stays on the server.</span></label>
      <div class="scan-photo-actions"><button class="feature-btn primary" type="button" onclick="identifyScannerPhoto()">Identify with AI</button><button class="feature-btn" type="button" onclick="readScannerPhotoOCR()">Read visible text locally</button><button class="feature-btn" type="button" onclick="clearScannerPhoto()">Clear photo</button></div>
      <div id="product-photo-result" aria-live="polite"></div></div></section>
      <p class="field-hint" style="margin:12px 3px">Catalog records and AI output are suggestions, not proof of authenticity or official specifications. Purchase price, purchase date, warranty, insurance and EMI stay blank unless you enter them. Add a receipt or document to support those details.</p>`;
  }
  ctx.setScannerPage(scannerPage);
  window.switchProductScan = mode => { activeTab = mode === 'photo' ? 'photo' : 'code'; window.stopProductCamera(); ctx.render(); };
  window.addEventListener('online', () => { const node = document.getElementById('scan-connectivity'); if (node) node.innerHTML = badge('Internet available'); });
  window.addEventListener('offline', () => { const node = document.getElementById('scan-connectivity'); if (node) node.innerHTML = badge('Offline · local scanning', 'offline'); });

  async function refreshScannerStatus() {
    if (!ctx.getBackendState().connected || ctx.getBackendState().offlineAuth) {
      const node = document.getElementById('scan-vision-status'); if (node) node.innerHTML = badge('AI needs the local server and an API key', 'ai-off');
      return;
    }
    try {
      const response = await fetch('/api/scanner/status', { cache: 'no-store' }), data = await response.json();
      scannerStatus = data;
      const vision = document.getElementById('scan-vision-status');
      if (vision) vision.innerHTML = data.visionConfigured ? badge(`AI photo · ${data.visionModel}`) : badge('AI photo not configured', 'ai-off');
      const providers = document.getElementById('scan-provider-status');
      if (providers) providers.innerHTML = badge(`${(data.productCodeSources || []).join(' · ')}${data.webSearchConfigured ? ' · Web search' : ''}`);
    } catch {
      const node = document.getElementById('scan-vision-status'); if (node) node.innerHTML = badge('Scanner API unavailable · manual mode works', 'ai-off');
    }
  }
  const originalRender = window.render;
  window.render = function () { originalRender(); if (ctx.getPage() === 'scanner') { refreshScannerStatus(); } };

  function localClassification(input) {
    const value = String(input || '').trim();
    if (/^(javascript|data|file|vbscript):/i.test(value)) return { type: 'unsafe-url', value: '' };
    if (/^https?:\/\//i.test(value)) {
      try { const url = new URL(value); const candidate = url.pathname.split('/').filter(Boolean).reverse().find(x => /^(\d{8}|\d{10}|\d{12,14})$/.test(x)) || ''; return { type: 'url', value, destination: { hostname: url.hostname, path: url.pathname }, identifier: candidate || null }; } catch { return { type: 'text', value }; }
    }
    const compact = value.replace(/[ -]/g, '');
    if (/^\d{15}$/.test(compact)) return { type: 'imei', value: compact, private: true };
    if (/^\d{9}[\dXx]$/.test(compact)) return { type: 'isbn', value: compact.toUpperCase(), identifier: compact.toUpperCase() };
    if (/^\d{8}$|^\d{12,14}$/.test(compact)) return { type: 'barcode', value: compact, identifier: compact };
    if (/^[a-z0-9][a-z0-9._/-]{2,79}$/i.test(value)) return { type: 'serial', value, private: true };
    return { type: 'text', value };
  }
  function safeHttps(value) { try { const url = new URL(String(value || '')); return url.protocol === 'https:' ? url.href : ''; } catch { return ''; } }
  function escAttr(value) { return esc(value).replace(/`/g, '&#96;'); }
  function displaySources(sources = []) {
    return sources.filter(Boolean).map(source => {
      const url = safeHttps(source.url), confidence = source.confidence ?? 'unrated';
      return `<div class="scan-source"><span>ⓘ</span><div><b>${esc(source.provider || 'Source')}</b>${url ? `<small><a href="${escAttr(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a></small>` : ''}<small>Retrieved ${esc(source.retrievedAt || 'now')} · Confidence ${esc(confidence)} · ${source.verified ? 'confirmed' : 'unverified suggestion'}</small></div></div>`;
    }).join('');
  }
  function conflictMarkup(items = []) {
    const fields = ['name', 'brand', 'model', 'category', 'color', 'dimensions', 'weight'];
    const conflicts = fields.map(field => {
      const values = items.map(item => ({ value: String(item?.[field] || '').trim(), provider: item?.source?.provider || 'AI suggestion' })).filter(item => item.value);
      const unique = [...new Set(values.map(item => item.value.toLocaleLowerCase()))];
      return unique.length > 1 ? { field, values } : null;
    }).filter(Boolean);
    if (!conflicts.length) return '';
    return `<div class="scan-warning"><b>Sources disagree. Check these fields before saving:</b>${conflicts.map(conflict => `<div style="margin-top:6px"><b>${esc(conflict.field)}:</b> ${conflict.values.map(item => `${esc(item.provider)} — ${esc(item.value)}`).join(' · ')}</div>`).join('')}</div>`;
  }
  function matchMarkup(match, index, label = '') {
    const source = match.source || {}, identifier = match.barcode || match.ean || match.upc || match.gtin || '';
    return `<div class="scan-match"><span class="feature-symbol">📦</span><div><h4>${esc(match.name || match.title || 'Catalog result')}</h4><p>${esc([match.brand, match.category, match.model].filter(Boolean).join(' · ') || 'Some catalog fields are unavailable')}</p><small>${esc(label || source.provider || 'Catalog')} · ${identifier ? `Code ${esc(identifier)} · ` : ''}${esc(source.confidence || 'medium')} confidence · ${source.verified ? 'confirmed' : 'review before saving'}</small>${source.url ? displaySources([source]) : ''}</div><button class="feature-btn primary" type="button" onclick="selectProductScanMatch(${index})">Review & edit</button></div>`;
  }
  function renderCodeResults(result) {
    const out = document.getElementById('product-scan-result'); if (!out) return;
    const scanned = result.scanned || result.classification || scannerState.classification || localClassification(scannerState.value);
    scannerState.classification = scanned;
    const status = result.message ? `<p class="field-hint">${esc(result.message)}</p>` : '';
    const qr = result.qrWarning ? `<div class="scan-warning">${esc(result.qrWarning)}${scanned.destination ? `<br>Destination host: <b>${esc(scanned.destination.hostname)}</b>` : ''}</div>` : '';
    const classification = `<div class="scan-source"><span>▦</span><div><b>Decoded ${esc(scanned.type || 'text')}${scannerState.format ? ` · ${esc(scannerState.format)}` : ''}</b><small>${esc(scanned.value || scannerState.value || 'No embedded product code')}</small>${scanned.private ? '<small>This identifier was not sent to a public lookup service.</small>' : ''}</div></div>`;
    const sourceRows = (result.providers || []).map(provider => `<span class="scan-status-chip ${provider.status === 'matched' ? '' : 'offline'}">${esc(provider.provider)} · ${esc(provider.status)}</span>`).join(' ');
    candidates = result.matches || [];
    const matches = candidates.length ? `${conflictMarkup(candidates)}<div class="scan-provenance">${candidates.map((match, index) => matchMarkup(match, index)).join('')}</div>` : '';
    const manual = `<div class="feature-actions"><button class="feature-btn primary" type="button" onclick="openScannerManual()">${candidates.length ? 'Add another manually' : 'Review and add manually'}</button><button class="feature-btn" type="button" onclick="scanAgain()">Scan again</button></div>`;
    out.innerHTML = `${classification}${qr}${sourceRows ? `<p>${sourceRows}</p>` : ''}${status}${matches}${manual}`;
  }

  window.lookupProductCode = async (value, format = '') => {
    const code = String(value || '').trim();
    if (!code) return ctx.toast('Scan or enter a barcode, QR value, serial number, or IMEI first.');
    if (code.length > 2048) return ctx.toast('That scan is too long to review.');
    window.stopProductCamera();
    window.photoScanCandidate = null;
    scannerState = { value: code, format: String(format || '').slice(0, 40), classification: localClassification(code) };
    const input = document.getElementById('manual-code'); if (input) input.value = code;
    const out = document.getElementById('product-scan-result'); if (out) out.innerHTML = '<div class="field-hint">Decoding value and checking configured public product catalogs…</div>';
    const state = ctx.getBackendState();
    try {
      let result;
      if (state.connected && !state.offlineAuth && navigator.onLine) {
        const response = await fetch('/api/scanner/lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Product lookup could not be completed.');
        result = data;
      } else {
        const classification = localClassification(code);
        result = { classification, scanned: classification, matches: [], providers: [], message: classification.type === 'imei' || classification.type === 'serial' ? 'Private identifier recognized. It was not sent to a product catalog.' : navigator.onLine ? 'Sign in through the MyVault server for product catalog lookup.' : 'Offline mode: code is decoded locally; catalog lookup is unavailable.' };
      }
      if (result.scanned?.type === 'unsafe-url') throw new Error('That QR link was not opened because its scheme is unsafe.');
      renderCodeResults(result);
    } catch (error) {
      const classification = localClassification(code);
      renderCodeResults({ scanned: classification, matches: [], providers: [{ provider: 'Online catalog', status: 'unavailable' }], message: `${error.message || 'Catalog lookup failed.'} The decoded value is still available for manual review.` });
    }
  };
  window.searchScannerCatalog = async query => {
    const value = String(query || '').trim(), output = document.getElementById('product-search-result');
    if (value.length < 2) return ctx.toast('Enter at least two letters to search product catalogs.');
    if (!ctx.getBackendState().connected || ctx.getBackendState().offlineAuth || !navigator.onLine) { if (output) output.innerHTML = '<p class="field-hint">Catalog search needs an internet connection to the MyVault server. You can still add the product manually.</p>'; return; }
    if (output) output.innerHTML = '<p class="field-hint">Searching configured product catalogs…</p>';
    try {
      const response = await fetch('/api/scanner/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: value }) }), data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Product catalog search failed.');
      candidates = data.matches || []; window.photoScanCandidate = null; scannerState = { value: '', format: '', classification: { type: 'text', value: '' } };
      const statuses = (data.providers || []).map(provider => `<span class="scan-status-chip ${provider.status === 'matched' ? '' : 'offline'}">${esc(provider.provider)} · ${esc(provider.status)}</span>`).join(' ');
      if (!candidates.length) { if (output) output.innerHTML = `<p>${statuses}</p><div class="scan-warning">No catalog match found. Search terms are not treated as verified product details.</div><button class="feature-btn primary" type="button" onclick="openScannerManual()">Enter product manually</button>`; return; }
      if (output) output.innerHTML = `<p>${statuses}</p>${candidates.map((match, index) => matchMarkup(match, index, match.source?.provider || 'Catalog search')).join('')}`;
    } catch (error) { if (output) output.innerHTML = `<div class="scan-warning">${esc(error.message || 'Search could not be completed.')}</div>`; }
  };

  async function supportedNativeFormats() {
    if (!('BarcodeDetector' in window)) return null;
    try { const available = await BarcodeDetector.getSupportedFormats(); const formats = requestedFormats.filter(format => available.includes(format)); return formats.length ? formats : null; } catch { return null; }
  }
  async function loadZXing() {
    if (window.ZXingBrowser) return;
    await ctx.ensureScript('https://unpkg.com/@zxing/browser@0.1.5/umd/zxing-browser.min.js');
    if (!window.ZXingBrowser) throw new Error('ZXing could not load. Use manual entry or try a supported browser.');
  }
  function setCameraMessage(message, isError = false) { const el = document.getElementById('camera-message'); if (el) { el.textContent = message; el.style.color = isError ? '#c35760' : ''; } }
  window.stopProductCamera = () => {
    activeScan++; if (scanTimer) clearTimeout(scanTimer); scanTimer = 0; scanBusy = false;
    try { stream?.getTracks().forEach(track => track.stop()); } catch { }
    stream = null; detector = null;
    try { scanControls?.stop?.(); } catch { }
    scanControls = null;
    const video = document.getElementById('product-video'); if (video) { video.pause(); video.srcObject = null; video.hidden = true; }
  };
  window.startProductCamera = async () => {
    window.stopProductCamera();
    const video = document.getElementById('product-video'); if (!video) return;
    video.hidden = false; setCameraMessage('Requesting camera permission…');
    const generation = activeScan;
    try {
      const formats = await supportedNativeFormats();
      if (formats && navigator.mediaDevices?.getUserMedia) {
        detector = new BarcodeDetector({ formats });
        const requestedStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
        if (generation !== activeScan) { requestedStream.getTracks().forEach(track => track.stop()); return; }
        stream = requestedStream;
        video.srcObject = stream; await video.play();
        setCameraMessage(`Camera ready · ${formats.map(x => x.replace('_', ' ').toUpperCase()).join(', ')}`);
        const detect = async () => {
          if (generation !== activeScan || !stream) return;
          if (!scanBusy && video.readyState >= 2) {
            scanBusy = true;
            try { const found = await detector.detect(video); if (found?.length) { const item = found[0]; const value = item.rawValue || ''; window.stopProductCamera(); window.lookupProductCode(value, item.format || ''); return; } }
            catch { }
            finally { scanBusy = false; }
          }
          if (generation === activeScan && stream) scanTimer = setTimeout(detect, 180);
        };
        detect(); return;
      }
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access is unavailable in this browser. Upload a barcode photo or enter the value manually.');
      await loadZXing();
      if (generation !== activeScan) return;
      const reader = new ZXingBrowser.BrowserMultiFormatReader();
      setCameraMessage('Opening camera with the multi-format barcode reader…');
      scanControls = await reader.decodeFromVideoDevice(undefined, video, (result, error, controls) => {
        if (result) { const value = result.getText(), format = result.getBarcodeFormat?.() || ''; try { controls?.stop?.(); } catch { } window.stopProductCamera(); window.lookupProductCode(value, format); }
      });
      setCameraMessage('Camera ready · ZXing multi-format reader');
    } catch (error) {
      window.stopProductCamera(); setCameraMessage(error.message || 'Camera could not start. Upload a code image or enter the value manually.', true);
      if (/permission|denied|notallowed/i.test(error.name || error.message || '')) ctx.toast('Allow camera access in your browser settings, or use image upload/manual entry.');
    }
  };
  window.scanProductImage = async file => {
    if (!file) return;
    if (!imageTypes.includes(file.type) || file.size > MAX_IMAGE) return ctx.toast('Choose a JPG, PNG or WebP barcode image under 8 MB.');
    const out = document.getElementById('product-scan-result'); if (out) out.innerHTML = '<div class="field-hint">Reading code from image locally…</div>';
    try {
      const formats = await supportedNativeFormats();
      if (formats && typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(file);
        try { const found = await new BarcodeDetector({ formats }).detect(bitmap); if (found?.length) return window.lookupProductCode(found[0].rawValue, found[0].format || ''); }
        finally { bitmap.close?.(); }
      }
      await loadZXing(); const reader = new ZXingBrowser.BrowserMultiFormatReader(), url = URL.createObjectURL(file);
      try { const result = await reader.decodeFromImageUrl(url); return window.lookupProductCode(result.getText(), result.getBarcodeFormat?.() || ''); }
      finally { URL.revokeObjectURL(url); }
    } catch (error) {
      if (out) out.innerHTML = `<div class="scan-warning">${esc(error.message || 'No supported code was found in the image. Try a sharper image, switch to Product photo for AI/OCR, or enter the code manually.')}</div><div class="feature-actions"><button class="feature-btn primary" type="button" onclick="switchProductScan('photo')">Try product photo</button><button class="feature-btn" type="button" onclick="openScannerManual()">Enter details manually</button></div>`;
    }
  };

  function imageFileError(file) {
    if (!file) return 'Choose a product photo first.';
    if (!imageTypes.includes(file.type)) return 'Choose a JPG, PNG or WebP image.';
    if (file.size > MAX_IMAGE) return 'Choose a product photo smaller than 8 MB.';
    return '';
  }
  window.scanProductPhoto = file => {
    const error = imageFileError(file); if (error) return ctx.toast(error);
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    pendingPhoto = file; photoUrl = URL.createObjectURL(file);
    const preview = document.getElementById('product-photo-preview');
    if (preview) preview.innerHTML = `<img class="scan-photo-preview" src="${photoUrl}" alt="Selected product photo preview"><div class="field-hint">${esc(file.name)} · ${(file.size / 1024).toFixed(0)} KB</div>`;
    const result = document.getElementById('product-photo-result'); if (result) result.innerHTML = '<div class="field-hint">Photo ready. Choose AI identification or local OCR. It will not be added to your vault until you save the reviewed product.</div>';
  };
  window.clearScannerPhoto = () => { pendingPhoto = null; if (photoUrl) URL.revokeObjectURL(photoUrl); photoUrl = ''; const file = document.querySelector('#product-scan-photo input[type=file]'); if (file) file.value = ''; const preview = document.getElementById('product-photo-preview'); if (preview) preview.replaceChildren(); const result = document.getElementById('product-photo-result'); if (result) result.replaceChildren(); };

  function fieldMeta(value, source) {
    if (!value || !source) return undefined;
    return { value, provider: source.provider, url: source.url || '', retrievedAt: source.retrievedAt || new Date().toISOString(), confidence: source.confidence ?? 'medium', verified: Boolean(source.verified) };
  }
  const aiFieldNames = ['name','brand','category','subcategory','model','sku','barcode','serial','imei','description','color','material','dimensions','weight','manufacturer','countryOfOrigin','technicalSpecifications','productFeatures'];
  function aiSourceFields(identification, source) { return Object.fromEntries(aiFieldNames.filter(key => identification?.[key]).map(key => [key, fieldMeta(identification[key], source)])); }
  function aiReviewCandidate(data) {
    const identification = data.identification || {}, source = data.source;
    return { ...identification, sourceRefs: [source, ...(data.catalog?.matches || []).map(item => item.source)].filter(Boolean), sourceFields: aiSourceFields(identification, source), confidence: identification.confidence, scanMethod: 'AI product photo', scanValue: identification.visibleText || '', imageUrl: '', imageFile: pendingPhoto };
  }
  function showAIResults(data) {
    const output = document.getElementById('product-photo-result'); if (!output) return;
    const ai = data.identification || {}, catalog = data.catalog || {};
    window.photoScanCandidate = aiReviewCandidate(data);
    candidates = catalog.matches || [];
    const aiReview = `<section class="card feature-card" style="margin-top:13px"><div class="panel-head"><div><h3>AI photo suggestion</h3><p class="panel-subtitle">${esc([ai.brand, ai.name, ai.model].filter(Boolean).join(' · ') || 'No confident name or model detected')}</p></div><span class="confidence">${Math.round(Number(ai.confidence || 0) * 100)}% visual confidence</span></div><p class="field-hint">AI visible-text and appearance suggestions are unverified. Nothing has been saved.</p>${ai.visibleText ? `<details><summary>Visible label text</summary><p class="field-hint">${esc(ai.visibleText)}</p></details>` : ''}${displaySources([data.source])}<button class="feature-btn primary" type="button" onclick="reviewAISuggestion()">Review AI suggestion</button></section>`;
    const matches = candidates.length ? `<section class="card feature-card" style="margin-top:12px"><h3>Online catalog matches</h3><p>These records came from configured catalog providers; they are not buyer or warranty records.</p>${candidates.map((match, index) => matchMarkup(match, index, match.source?.provider || 'Catalog search')).join('')}</section>` : `<section class="card feature-card" style="margin-top:12px"><h3>No catalog match returned</h3><p class="field-hint">You can still review the visible label suggestion or enter the product manually.</p></section>`;
    output.innerHTML = aiReview + conflictMarkup([ai, ...candidates]) + matches;
  }
  window.identifyScannerPhoto = async () => {
    const error = imageFileError(pendingPhoto); if (error) return ctx.toast(error);
    if (!document.getElementById('ai-photo-consent')?.checked) return ctx.toast('Check the consent box before sending the photo to the AI provider.');
    const state = ctx.getBackendState(), output = document.getElementById('product-photo-result');
    if (!state.connected || state.offlineAuth || !navigator.onLine) { if (output) output.innerHTML = '<div class="scan-warning">AI identification needs the signed-in MyVault server, an internet connection, and OPENAI_API_KEY. Use local OCR or manual entry here.</div>'; return ctx.toast('AI photo identification is unavailable offline or without server configuration.'); }
    if (output) output.innerHTML = '<div class="field-hint">Sending the selected image to the configured vision model for visible product and label identification…</div>';
    try {
      const response = await fetch('/api/scanner/identify', { method: 'POST', headers: { 'Content-Type': pendingPhoto.type }, body: pendingPhoto });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'AI identification could not be completed.');
      showAIResults(data);
    } catch (error) {
      if (output) output.innerHTML = `<div class="scan-warning">${esc(error.message || 'AI identification is unavailable.')} You can still read the photo locally with OCR, then confirm or edit every field.</div><div class="feature-actions"><button class="feature-btn primary" type="button" onclick="readScannerPhotoOCR()">Read visible text locally</button><button class="feature-btn" type="button" onclick="openScannerManual()">Enter product manually</button></div>`;
    }
  };
  window.reviewAISuggestion = () => { if (window.photoScanCandidate) openScannerReview(window.photoScanCandidate); };
  window.selectProductScanMatch = index => {
    const match = candidates[index]; if (!match) return;
    const scan = scannerState, ai = window.photoScanCandidate || {};
    const source = match.source || {};
    const data = { ...ai };
    for (const key of ['name','brand','category','subcategory','model','sku','barcode','description','dimensions','weight','manufacturer','productFeatures']) if (match[key]) data[key] = match[key];
    if (match.imageUrl && safeHttps(match.imageUrl)) data.imageUrl = safeHttps(match.imageUrl);
    data.sourceRefs = [...(ai.sourceRefs || []), source].filter((item, i, all) => item?.url && all.findIndex(x => x.url === item.url) === i);
    data.sourceFields = { ...(ai.sourceFields || {}) };
    for (const key of ['name','brand','category','model','sku','barcode','description','dimensions','weight','manufacturer','productFeatures']) if (match[key]) data.sourceFields[key] = fieldMeta(match[key], source);
    if (match.imageUrl) data.sourceFields.imageUrl = fieldMeta(match.imageUrl, source);
    if (!ai.scanMethod) { data.scanMethod = 'Barcode / QR'; data.scanValue = scan.value; if (scan.classification?.type === 'url') data.qrInfo = scan.value; else if (scan.classification?.type === 'serial') data.serial = scan.value; else if (scan.classification?.type === 'imei') data.imei = scan.value; else data.barcode = match.barcode || match.ean || match.upc || scan.value; }
    openScannerReview(data);
  };
  window.openScannerManual = () => {
    const classification = scannerState.classification || localClassification(scannerState.value);
    const data = { category: '', sourceRefs: [], sourceFields: {}, scanMethod: 'Manual / barcode entry', scanValue: scannerState.value };
    if (classification.type === 'url') data.qrInfo = classification.value;
    else if (classification.type === 'serial') data.serial = classification.value;
    else if (classification.type === 'imei') data.imei = classification.value;
    else data.barcode = classification.identifier || classification.value;
    data.barcodeFormat = scannerState.format;
    openScannerReview(data);
  };
  window.scanAgain = () => { candidates = []; window.photoScanCandidate = null; scannerState = { value: '', format: '', classification: null }; const input = document.getElementById('manual-code'); if (input) input.value = ''; const result = document.getElementById('product-scan-result'); if (result) result.replaceChildren(); window.stopProductCamera(); };

  function normalizeVisibleText(text) { return String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 60); }
  window.readScannerPhotoOCR = async () => {
    const error = imageFileError(pendingPhoto); if (error) return ctx.toast(error);
    const output = document.getElementById('product-photo-result'); if (output) output.innerHTML = '<div class="field-hint">Reading text locally in this browser…</div>';
    try {
      await ctx.ensureScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
      const result = await Tesseract.recognize(pendingPhoto, 'eng'), text = String(result.data.text || '').trim();
      if (!text) throw new Error('No legible text found. Try a sharper label photo or use manual entry.');
      const source = { provider: 'Browser OCR (Tesseract.js)', url: '', retrievedAt: new Date().toISOString(), confidence: 'text recognition only', verified: false, verification: 'OCR transcription; not a product identity match.' };
      window.ocrPhotoCandidate = { name: '', brand: '', category: '', model: '', barcode: '', visibleText: text, sourceRefs: [source], sourceFields: {}, scanMethod: 'Local product photo OCR', scanValue: text, imageFile: pendingPhoto };
      const lines = normalizeVisibleText(text);
      if (output) output.innerHTML = `<section class="card feature-card" style="margin-top:12px"><h3>Text read from photo</h3><p class="field-hint">OCR only transcribes visible text; it does not confirm the product or its specifications.</p>${displaySources([source])}<textarea id="scanner-ocr-text" style="width:100%;min-height:120px;margin:10px 0;padding:10px;border:1px solid var(--line);border-radius:8px">${esc(lines.join('\n'))}</textarea><button class="feature-btn primary" type="button" onclick="reviewScannerOCR()">Review and edit product</button></section>`;
    } catch (error) {
      if (output) output.innerHTML = `<div class="scan-warning">${esc(error.message || 'OCR could not read the photo.')} Manual product entry is available.</div><button class="feature-btn primary" type="button" onclick="openScannerManual()">Enter product manually</button>`;
    }
  };
  window.reviewScannerOCR = () => {
    const candidate = { ...(window.ocrPhotoCandidate || {}), visibleText: document.getElementById('scanner-ocr-text')?.value || '' };
    const lines = normalizeVisibleText(candidate.visibleText);
    candidate.model = (candidate.visibleText.match(/(?:model(?:\s*(?:no\.?|number))?|sku)\s*[:#-]?\s*([A-Z0-9][A-Z0-9._/-]{2,})/i) || [])[1] || '';
    candidate.name = lines.find(line => line.length > 3 && !/(model|serial|made in|input|output|voltage|warranty|www\.|https?)/i.test(line)) || '';
    openScannerReview(candidate);
  };

  function specText(candidate) {
    if (candidate.technicalSpecifications) return candidate.technicalSpecifications;
    if (candidate.specifications && typeof candidate.specifications === 'object') return Object.entries(candidate.specifications).map(([key, value]) => `${key}: ${value}`).join('\n');
    return '';
  }
  function formField(name, label, value = '', type = 'text', options = {}) {
    const hint = options.hint ? `<span class="field-hint">${esc(options.hint)}</span>` : '';
    const attrs = `${options.required ? ' required' : ''}${options.step ? ` step="${options.step}"` : ''}${options.min !== undefined ? ` min="${options.min}"` : ''}`;
    if (type === 'textarea') return `<div class="field ${options.full ? 'full' : ''}"><label>${esc(label)}</label><textarea name="${name}"${attrs}>${esc(value)}</textarea>${hint}</div>`;
    return `<div class="field ${options.full ? 'full' : ''}"><label>${esc(label)}</label><input name="${name}" type="${type}" value="${esc(value)}"${attrs}>${hint}</div>`;
  }
  function fileField(name, label, accept, hint) { return `<div class="field full"><label>${esc(label)}</label><input name="${name}" type="file" accept="${accept}"><span class="field-hint">${esc(hint)}</span></div>`; }
  function openScannerReview(data = {}) {
    const d = { ...data }, specs = d.specifications || {};
    window.currentScannerReview = d;
    const photoPreview = pendingPhoto ? `<img class="scan-photo-preview" src="${photoUrl}" alt="Selected product photo">` : d.imageUrl && safeHttps(d.imageUrl) ? `<img class="scan-photo-preview" src="${escAttr(safeHttps(d.imageUrl))}" alt="Catalog reference photo" referrerpolicy="no-referrer">` : '';
    const sources = Array.isArray(d.sourceRefs) ? d.sourceRefs : [];
    document.getElementById('modal-root').innerHTML = `<div class="modal-backdrop" onclick="if(event.target===this)closeModal()"><section class="modal scan-review-modal" role="dialog" aria-modal="true" aria-labelledby="scan-review-title"><div class="modal-head"><div><h2 id="scan-review-title">Review product before saving</h2><p>Correct every suggestion. Purchase and coverage details stay blank until you enter them.</p></div><button class="close" type="button" aria-label="Close" onclick="closeModal()">✕</button></div>${photoPreview}<div class="scan-warning">Catalog and AI fields are unverified suggestions. MyVault does not infer your purchase price, warranty, insurance or EMI. No product is saved until you choose Save.</div>
      <form id="scanner-review-form" onsubmit="saveScannerProduct(event)"><div class="form-grid">${formField('name','PRODUCT NAME *',d.name||'','text',{required:true,full:true})}${formField('brand','BRAND',d.brand)}${formField('category','CATEGORY',d.category)}${formField('subcategory','SUBCATEGORY',d.subcategory)}${formField('model','MODEL NUMBER',d.model)}${formField('sku','SKU',d.sku)}${formField('barcode','BARCODE / ISBN',d.barcode||d.code)}${formField('barcodeFormat','BARCODE FORMAT',d.barcodeFormat||scannerState.format)}${formField('serial','SERIAL NUMBER',d.serial)}${formField('imei','IMEI',d.imei)}${formField('qrInfo','QR INFORMATION / URL',d.qrInfo,'text',{full:true})}${formField('description','DESCRIPTION',d.description||'','textarea',{full:true})}${formField('color','COLOUR',d.color||specs.color)}${formField('material','MATERIAL',d.material||specs.material)}${formField('dimensions','DIMENSIONS',d.dimensions||specs.dimensions)}${formField('weight','WEIGHT',d.weight||specs.weight)}${formField('manufacturer','MANUFACTURER',d.manufacturer||specs.manufacturer)}${formField('countryOfOrigin','COUNTRY OF ORIGIN',d.countryOfOrigin||specs.countryOfOrigin)}${formField('productFeatures','FEATURES',d.productFeatures||'','textarea',{full:true})}${formField('technicalSpecifications','TECHNICAL SPECIFICATIONS',specText(d),'textarea',{full:true,hint:'Enter each specification on its own line; use “Name: value” when possible.'})}</div>
      <details open><summary>Purchasing details · enter from your receipt</summary><div class="form-grid">${formField('price','PURCHASE PRICE (₹)',d.price??'','number',{min:0,step:'0.01'})}${formField('originalPrice','ORIGINAL PRICE / MRP (₹)',d.originalPrice??'','number',{min:0,step:'0.01'})}${formField('date','PURCHASE DATE',d.purchaseDate||d.date||'','date')}${formField('seller','SELLER / STORE',d.seller)}${formField('sellerWebsite','SELLER WEBSITE',d.sellerWebsite,'url')}${formField('orderId','ORDER ID',d.orderId)}${formField('invoiceNumber','INVOICE NUMBER',d.invoiceNumber||d.invoice)}${formField('paymentMethod','PAYMENT METHOD',d.paymentMethod)}${formField('gstDetails','TAX / GST DETAILS',d.gstDetails)}${formField('notes','NOTES',d.notes||'','textarea',{full:true})}${fileField('invoiceFile','PURCHASE INVOICE',documentTypes.join(','),'PDF, JPG, PNG or WebP · up to 12 MB')}</div></details>
      <details><summary>Warranty · add only from your warranty terms</summary><div class="form-grid">${formField('warrantyProvider','WARRANTY PROVIDER',d.warrantyProvider)}${formField('warrantyDuration','WARRANTY DURATION',d.warrantyDuration)}${formField('warrantyStart','WARRANTY START DATE',d.warrantyStart,'date')}${formField('warranty','WARRANTY EXPIRY DATE',d.warranty||d.warrantyExpiry||'','date')}${formField('warrantyConditions','WARRANTY CONDITIONS',d.warrantyConditions||'','textarea',{full:true})}${fileField('warrantyFile','WARRANTY DOCUMENT',documentTypes.join(','),'PDF, JPG, PNG or WebP · up to 12 MB')}</div></details>
      <details><summary>Insurance · optional</summary><div class="form-grid">${formField('insuranceProvider','INSURANCE COMPANY',d.insuranceProvider)}${formField('policyNumber','POLICY NUMBER',d.policyNumber)}${formField('insurancePremium','PREMIUM (₹)',d.insurancePremium??'','number',{min:0,step:'0.01'})}${formField('insuranceStart','POLICY START DATE',d.insuranceStart||'','date')}${formField('insuranceExpiry','POLICY EXPIRY DATE',d.insuranceExpiry||'','date')}${fileField('insuranceFile','INSURANCE DOCUMENT',documentTypes.join(','),'PDF, JPG, PNG or WebP · up to 12 MB')}</div></details>
      <details><summary>EMI · record the lender’s actual terms</summary><div class="form-grid">${formField('emiLender','LENDER',d.emiLender)}${formField('downPayment','DOWN PAYMENT (₹)',d.downPayment??'','number',{min:0,step:'0.01'})}${formField('loanAmount','LOAN AMOUNT (₹)',d.loanAmount??'','number',{min:0,step:'0.01'})}${formField('emiApr','INTEREST RATE / APR (%)',d.emiApr??'','number',{min:0,step:'0.01'})}${formField('emiAmount','MONTHLY EMI (₹)',d.emiAmount??'','number',{min:0,step:'0.01'})}${formField('emiTerm','NUMBER OF INSTALLMENTS',d.emiTerm??'','number',{min:1,step:'1'})}${formField('emiStart','FIRST EMI DUE DATE',d.emiStart||'','date')}${formField('emiNext','NEXT PAYMENT DATE',d.emiNext||'','date')}${formField('emiTime','NEXT PAYMENT TIME',d.emiTime||'09:00','time')}${formField('emiBalance','REMAINING PRINCIPAL (₹)',d.emiBalance??'','number',{min:0,step:'0.01'})}</div></details>
      ${fileField('productPhoto','PRODUCT PHOTO',imageTypes.join(','),'JPG, PNG or WebP · up to 8 MB. The selected scan photo will be used if no replacement is chosen.')}
      <div class="scan-provenance"><b style="font-size:10px">Information sources</b>${sources.length ? displaySources(sources) : '<p class="field-hint">No catalog or AI source. Fields entered here will be recorded as user input.</p>'}</div>
      <p class="field-hint">Source suggestions remain marked unverified. If you change a suggested value, MyVault records it as your edit. Uploaded files are stored with this vault when the local server is connected; browser-only mode stores them on this device.</p>
      <div class="modal-actions"><button type="button" class="secondary" onclick="closeModal()">Cancel</button><button type="button" class="secondary" onclick="scanAgain()">Scan again</button><button class="primary">Save to MyVault</button></div></form></section></div>`;
  }

  function duplicateFor(product) {
    const norm = value => String(value || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
    const keys = ['barcode', 'serial', 'imei'].map(key => norm(product[key])).filter(Boolean);
    return ctx.getProducts().find(existing => keys.some(key => ['barcode', 'serial', 'imei'].some(field => norm(existing[field]) === key)));
  }
  async function storeScannerFile(key, file) {
    let serverSaved = false;
    const state = ctx.getBackendState();
    if (state.connected && !state.offlineAuth) {
      const response = await fetch(`/api/files/${encodeURIComponent(key)}`, { method: 'POST', headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name || key) }, body: file });
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || `Uploaded file could not be saved (HTTP ${response.status}).`); }
      serverSaved = true;
    }
    try { await ctx.filePut(key, file); }
    catch (error) { if (!serverSaved) throw error; }
    return serverSaved;
  }
  async function removeScannerFile(key) {
    try { const state = ctx.getBackendState(); if (state.connected && !state.offlineAuth) await fetch(`/api/files/${encodeURIComponent(key)}`, { method: 'DELETE' }); } catch { }
    try { await ctx.fileDelete(key); } catch { }
  }
  async function pdfCompatiblePhoto(file) {
    if (!file || file.type !== 'image/webp') return file;
    if (typeof createImageBitmap !== 'function') throw new Error('This browser cannot prepare a WebP photo for the product PDF. Choose a JPG or PNG photo instead.');
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 3000 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d'); if (!context) throw new Error('The product photo could not be prepared.');
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('The product photo could not be converted for the PDF.')), 'image/jpeg', 0.9));
      if (blob.size > MAX_IMAGE) throw new Error('The converted product photo is too large. Choose a smaller image.');
      const fileName = `${String(file.name || 'product-photo').replace(/\.[^.]+$/, '')}.jpg`;
      return new File([blob], fileName, { type: 'image/jpeg', lastModified: file.lastModified || Date.now() });
    } finally { bitmap.close?.(); }
  }
  function sourceFieldsForSave(d, submitted) {
    const original = d.sourceFields || {}, result = {};
    for (const [key, value] of Object.entries(submitted)) {
      if (value === undefined || value === null || String(value).trim() === '') continue;
      const old = original[key];
      if (old && String(old.value ?? d[key] ?? '') === String(value)) result[key] = old;
      else result[key] = { value: String(value), provider: 'User input', url: '', retrievedAt: new Date().toISOString(), confidence: 'user-entered', verified: true };
    }
    return result;
  }
  function parseSpecifications(form) {
    const output = {};
    for (const key of ['color', 'material', 'dimensions', 'weight', 'manufacturer', 'countryOfOrigin']) { const value = String(form.get(key) || '').trim(); if (value) output[key] = value; }
    for (const line of String(form.get('technicalSpecifications') || '').split(/\r?\n/)) { const match = line.match(/^\s*([^:]{1,80})\s*:\s*(.{1,240})\s*$/); if (match) output[match[1].trim()] = match[2].trim(); }
    return output;
  }
  window.saveScannerProduct = async event => {
    event.preventDefault();
    const form = event.currentTarget, values = new FormData(form), name = String(values.get('name') || '').trim();
    if (!name) return ctx.toast('Enter a product name before saving.');
    const purchasePrice = values.get('price') === '' ? '' : Number(values.get('price'));
    if (purchasePrice !== '' && (!Number.isFinite(purchasePrice) || purchasePrice < 0)) return ctx.toast('Enter a valid purchase price in rupees.');
    const draft = window.currentScannerReview || {};
    const productId = `scan-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const files = [['productPhoto', values.get('productPhoto'), 'product'], ['invoiceFile', values.get('invoiceFile'), 'invoice'], ['warrantyFile', values.get('warrantyFile'), 'warranty'], ['insuranceFile', values.get('insuranceFile'), 'insurance']];
    for (const [field, file, kind] of files) {
      if (!(file instanceof File) || !file.size) continue;
      if (kind === 'product' ? (!imageTypes.includes(file.type) || file.size > MAX_IMAGE) : (!documentTypes.includes(file.type) || file.size > MAX_DOCUMENT)) return ctx.toast(kind === 'product' ? 'Product photos must be JPG, PNG or WebP under 8 MB.' : 'Documents must be PDF, JPG, PNG or WebP under 12 MB.');
    }
    const product = {
      id: productId, name, brand: String(values.get('brand') || '').trim(), category: String(values.get('category') || 'Other').trim(), subcategory: String(values.get('subcategory') || '').trim(),
      model: String(values.get('model') || '').trim(), sku: String(values.get('sku') || '').trim(), barcode: String(values.get('barcode') || '').trim(), barcodeFormat: String(values.get('barcodeFormat') || '').trim(),
      serial: String(values.get('serial') || '').trim(), imei: String(values.get('imei') || '').trim(), qrInfo: String(values.get('qrInfo') || '').trim(), description: String(values.get('description') || '').trim(),
      specifications: parseSpecifications(values), technicalSpecifications: String(values.get('technicalSpecifications') || '').trim(), productFeatures: String(values.get('productFeatures') || '').trim(),
      price: purchasePrice, originalPrice: values.get('originalPrice') === '' ? '' : Number(values.get('originalPrice')), date: String(values.get('date') || ''), purchaseDate: String(values.get('date') || ''),
      seller: String(values.get('seller') || '').trim(), sellerWebsite: String(values.get('sellerWebsite') || '').trim(), orderId: String(values.get('orderId') || '').trim(), invoiceNumber: String(values.get('invoiceNumber') || '').trim(), invoice: String(values.get('invoiceNumber') || '').trim(), paymentMethod: String(values.get('paymentMethod') || '').trim(), gstDetails: String(values.get('gstDetails') || '').trim(),
      warrantyProvider: String(values.get('warrantyProvider') || '').trim(), warrantyDuration: String(values.get('warrantyDuration') || '').trim(), warrantyStart: String(values.get('warrantyStart') || ''), warranty: String(values.get('warranty') || ''), warrantyConditions: String(values.get('warrantyConditions') || '').trim(),
      notes: String(values.get('notes') || '').trim(), sourceRefs: Array.isArray(draft.sourceRefs) ? draft.sourceRefs : [], scanHistory: [{ method: draft.scanMethod || 'Product scan', value: String(draft.scanValue || ''), format: String(draft.barcodeFormat || scannerState.format || ''), scannedAt: new Date().toISOString() }],
      sourceFields: sourceFieldsForSave(draft, Object.fromEntries(['name','brand','category','subcategory','model','sku','barcode','barcodeFormat','serial','imei','qrInfo','description','color','material','dimensions','weight','manufacturer','countryOfOrigin','technicalSpecifications','productFeatures','price','originalPrice','date','seller','sellerWebsite','orderId','invoiceNumber','paymentMethod','gstDetails','warrantyProvider','warrantyDuration','warrantyStart','warranty','warrantyConditions','notes'].map(key => [key, values.get(key)]))), confidence: Number(draft.confidence || 0), emoji: '📦', tone: '#eef0ff'
    };
    if (draft.imageUrl && safeHttps(draft.imageUrl)) product.imageUrl = safeHttps(draft.imageUrl);
    if (product.originalPrice !== '' && (!Number.isFinite(product.originalPrice) || product.originalPrice < 0)) return ctx.toast('Enter a valid original price or leave it blank.');
    const duplicate = duplicateFor(product);
    if (duplicate) { document.getElementById('modal-root').innerHTML = `<div class="modal-backdrop"><section class="modal"><div class="modal-head"><div><h2>Possible duplicate found</h2><p>This barcode or identifier already belongs to a saved product.</p></div><button class="close" type="button" onclick="closeModal()">✕</button></div><div class="scan-duplicate">▦ <b>${esc(duplicate.name)}</b> · ${esc(duplicate.brand || duplicate.category || '')}</div><div class="modal-actions"><button class="secondary" type="button" onclick="closeModal()">Cancel</button><button class="primary" type="button" onclick="closeModal();openProductDetails('${esc(duplicate.id)}')">View existing product</button></div></section></div>`; return; }
    const savedFiles = [];
    let photoFile = values.get('productPhoto')?.size ? values.get('productPhoto') : pendingPhoto;
    const store = async (file, kind) => { if (!file || !file.size) return ''; const key = `${kind}-${crypto.randomUUID()}`; await storeScannerFile(key, file); savedFiles.push(key); return key; };
    const documentRecords = [];
    let stagedPolicy = null, stagedPlan = null;
    try {
      photoFile = await pdfCompatiblePhoto(photoFile);
      if (photoFile) { product.imageKey = await store(photoFile, 'product-scan'); product.imageName = photoFile.name || `${name}-photo`; }
      for (const [field, kind, label, category] of [['invoiceFile','invoice', 'Purchase invoice','Invoice'], ['warrantyFile','warranty','Warranty document','Warranty certificate']]) {
        const file = values.get(field); if (!file?.size) continue;
        const key = await store(file, kind);
        documentRecords.push({ id: `scan-doc-${crypto.randomUUID()}`, productId, name: `${name} — ${label}`, label, category, type: `${category} · ${name}`, date: ctxDate(), fileKey: key, fileName: file.name, source: 'Product scanner review' });
        if (field === 'invoiceFile' && !product.invoiceNumber) product.invoiceNumber = file.name;
      }
      const insuranceProvider = String(values.get('insuranceProvider') || '').trim(), policyNumber = String(values.get('policyNumber') || '').trim(), premium = values.get('insurancePremium') === '' ? '' : Number(values.get('insurancePremium'));
      if (insuranceProvider || policyNumber || premium !== '') {
        if (!insuranceProvider) throw new Error('Enter the insurance company or clear the insurance fields.');
        if (premium === '' || !Number.isFinite(premium) || premium < 0) throw new Error('Enter a valid insurance premium in rupees.');
        const policyFile = values.get('insuranceFile');
        const policy = { id: `${productId}-policy`, productId, provider: insuranceProvider, number: policyNumber, type: 'Product insurance', premium, frequency: 'Yearly', startDate: String(values.get('insuranceStart') || ''), expiry: String(values.get('insuranceExpiry') || ''), fileKey: '', fileName: '' };
        if (policyFile?.size) { policy.fileKey = await store(policyFile, 'insurance'); policy.fileName = policyFile.name; }
        stagedPolicy = policy; product.insured = true;
      }
      const emiFields = ['emiLender','downPayment','loanAmount','emiApr','emiAmount','emiTerm','emiStart','emiNext','emiTime','emiBalance'];
      const hasEmi = emiFields.some(field => String(values.get(field) || '').trim());
      if (hasEmi) {
        const lender = String(values.get('emiLender') || '').trim(), amount = Number(values.get('emiAmount')), term = Number(values.get('emiTerm')), firstDue = String(values.get('emiStart') || ''), next = String(values.get('emiNext') || '');
        if (!lender || !Number.isFinite(amount) || amount <= 0 || !Number.isInteger(term) || term < 1 || !firstDue || !next) throw new Error('For EMI, enter lender, monthly installment, whole-number tenure, first due date and next due date.');
        const balance = Number(values.get('emiBalance') || values.get('loanAmount') || 0), apr = Number(values.get('emiApr') || 0), day = Number(firstDue.slice(-2));
        const loanAmount = Number(values.get('loanAmount') || balance), downPayment = Number(values.get('downPayment') || 0), validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00`));
        if (!Number.isFinite(balance) || balance < 0 || !Number.isFinite(apr) || apr < 0 || !Number.isFinite(loanAmount) || loanAmount < 0 || !Number.isFinite(downPayment) || downPayment < 0 || !validDate(firstDue) || !validDate(next) || next < firstDue) throw new Error('Enter valid EMI dates and non-negative loan, balance, down payment and interest amounts.');
        stagedPlan = { id: `${productId}-emi`, productId, lender, emi: amount, balance, apr, term, paid: 0, firstDue, dueDay: day, next, nextTime: String(values.get('emiTime') || '09:00'), loanAmount, purchaseTotal: purchasePrice === '' ? undefined : purchasePrice, downPayment, payments: [] };
        product.financed = true;
      }
      if (values.get('insuranceFile')?.size && !stagedPolicy) throw new Error('Add an insurance company and premium before attaching an insurance policy.');
      if (stagedPolicy) ctx.getPolicies().push(stagedPolicy);
      if (stagedPlan) ctx.getPlans().push(stagedPlan);
      ctx.getProducts().push(product); ctx.getDocuments().unshift(...documentRecords); ctx.save(); ctx.persist();
      ctx.addActivity(['▦', `${name} added from the product scanner`, `${ctxDate()} · reviewed before saving`, 'blue']);
      pendingPhoto = null; if (photoUrl) URL.revokeObjectURL(photoUrl); photoUrl = '';
      ctx.closeModal(); ctx.setPage('products'); ctx.toast(documentRecords.length ? 'Product and original documents saved to your vault ✓' : 'Reviewed product saved to your vault ✓');
    } catch (error) {
      for (const key of savedFiles) await removeScannerFile(key);
      return ctx.toast(error.message || 'The product could not be saved. Check the file and EMI details.');
    }
  };
  function ctxDate() { return new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date()); }

  function downloadBlob(filename, content, mime) { const blob = new Blob([content], { type: mime }), url = URL.createObjectURL(blob), anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 2500); }
  function csvCell(value) { let text = String(value ?? ''); if (/^[\s]*[=+@\-\t\r]/.test(text)) text = `'${text}`; return `"${text.replace(/"/g, '""')}"`; }
  function localCsv(product) {
    const rows = [['Section','Field','Value','Source','Retrieved at']], add = (section, key, value, meta = {}) => { if (value === '' || value === null || value === undefined) return; rows.push([section,key,value,meta.provider||'User record',meta.retrievedAt||'']); };
    for (const key of ['name','brand','category','subcategory','model','sku','barcode','barcodeFormat','serial','imei','qrInfo','description','price','originalPrice','date','seller','sellerWebsite','orderId','invoiceNumber','paymentMethod','gstDetails','warrantyProvider','warrantyDuration','warrantyStart','warranty','warrantyConditions','notes']) add('Product',key,product[key],product.sourceFields?.[key]);
    for (const [key,value] of Object.entries(product.specifications || {})) add('Specifications',key,value,product.sourceFields?.[key]);
    const productId = String(product.id);
    for (const [index, plan] of ctx.getPlans().filter(item => String(item.productId) === productId).entries()) for (const [key,value] of Object.entries(plan)) if (!['id','productId'].includes(key)) add(`EMI ${index + 1}`, key, value);
    for (const [index, policy] of ctx.getPolicies().filter(item => String(item.productId) === productId).entries()) for (const [key,value] of Object.entries(policy)) if (!['id','productId','fileKey'].includes(key)) add(`Insurance ${index + 1}`, key, value);
    for (const [index, doc] of ctx.getDocuments().filter(item => String(item.productId || '') === productId).entries()) for (const key of ['name','label','category','type','date','fileName']) add(`Document ${index + 1}`,key,doc[key]);
    for (const [key,source] of Object.entries(product.sourceFields || {})) add('Field source',key,JSON.stringify(source),source);
    for (const source of product.sourceRefs || []) add('Source reference',source.provider,source.url,source);
    return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
  }
  window.downloadProductCsv = async id => {
    const product = ctx.getProducts().find(item => String(item.id) === String(id)); if (!product) return ctx.toast('Product not found.');
    const state = ctx.getBackendState();
    if (state.connected && !state.offlineAuth) {
      const link = document.createElement('a'); link.href = `/api/products/${encodeURIComponent(String(product.id))}/details.csv`; link.download = ''; document.body.append(link); link.click(); link.remove(); return;
    }
    const filename = `MyVault_${String(product.name || 'Product').replace(/[^a-z0-9]+/gi,'_').replace(/^_+|_+$/g,'')}_Details.csv`;
    downloadBlob(filename, localCsv(product), 'text/csv;charset=utf-8');
  };
  const openDetailsBeforeScanner = window.openProductDetails;
  window.openProductDetails = async id => {
    await openDetailsBeforeScanner(id);
    const product = ctx.getProducts().find(item => String(item.id) === String(id)), modal = document.querySelector('#modal-root .product-details-modal'); if (!product || !modal) return;
    if (!modal.querySelector('[data-scanner-record]')) {
      const section = document.createElement('section'); section.className = 'product-detail-section'; section.dataset.scannerRecord = '1'; section.innerHTML = '<h3>Scanner details & sources</h3>';
      const fields = [['Category',product.category],['Subcategory',product.subcategory],['Model',product.model],['SKU',product.sku],['Barcode',product.barcode],['Serial number',product.serial],['IMEI',product.imei],['Description',product.description],...Object.entries(product.specifications || {})];
      const visible = fields.filter(([,value]) => value !== undefined && value !== null && String(value).trim());
      if (visible.length) for (const [label,value] of visible) { const row=document.createElement('div');row.className='product-detail-row';const key=document.createElement('span');key.textContent=label;const val=document.createElement('b');val.textContent=String(value);row.append(key,val);section.append(row); }
      else { const p=document.createElement('p');p.textContent='No scanner specifications recorded.';section.append(p); }
      for (const source of product.sourceRefs || []) { const url=safeHttps(source.url); if(!url)continue; const row=document.createElement('div');row.className='product-detail-row';const label=document.createElement('span');label.textContent=source.provider||'Information source';const a=document.createElement('a');a.href=url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=url;const meta=document.createElement('small');meta.textContent=`Retrieved ${source.retrievedAt||'date not recorded'} · ${source.verified?'confirmed':'unverified'} · ${source.confidence||'unrated'} confidence`;row.append(label,a,meta);section.append(row); }
      const actions = modal.querySelector('.modal-actions'); if (actions) modal.querySelector('.product-details-modal .modal-head')?.after(section); else modal.append(section);
      const csv = document.createElement('button'); csv.type='button';csv.className='feature-btn';csv.textContent='⇩ Download CSV';csv.setAttribute('aria-label',`Download ${product.name} details as CSV`);csv.onclick=()=>window.downloadProductCsv(product.id);actions?.append(csv);
    }
  };
})();
