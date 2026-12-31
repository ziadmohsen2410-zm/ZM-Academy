// Automatic print-copy compression: renders a note's pages once, at print
// width, and rebuilds a small image PDF. The original file is never touched
// (students keep the full-quality copy); only the one-time library print
// link serves this small copy, so the whole file arrives in seconds instead
// of tens of seconds on a library connection. Runs entirely in the browser
// of whoever already holds the file (uploader, or the admin panel preparing
// a pending request in memory — nothing is saved to that device).
(function () {
  'use strict';
  var TARGET_WIDTH = 900; // same width the print-only page renders at
  var JPEG_QUALITY = 0.58;
  var MIN_GAIN = 0.75; // keep the copy only if at most 75% of the original

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    });
  }
  var pdfJsReady = null;
  function preparePdfJs() {
    if (window.pdfjsLib) return Promise.resolve();
    if (!pdfJsReady) {
      var base = 'assets/pdfjs/';
      // Pages live at the site root; the print page preloads from the same base.
      pdfJsReady = loadScript(base + 'pdf.min.js').then(function () {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
      }).catch(function (e) { pdfJsReady = null; throw e; });
    }
    return pdfJsReady;
  }

  function canvasJpeg(canvas) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (b) { b ? resolve(b) : reject(new Error('jpeg')); }, 'image/jpeg', JPEG_QUALITY);
    });
  }

  // Minimal PDF writer: one full-page JPEG per page (DCTDecode), A4-ish
  // page box scaled from the rendered page aspect.
  function buildPdf(pages) {
    var enc = new TextEncoder();
    var chunks = [];
    var offsets = [];
    var pos = 0;
    function push(bytes) { chunks.push(bytes); pos += bytes.length; }
    function text(s) { push(enc.encode(s)); }
    var pageCount = pages.length;
    // Object layout: 1 catalog, 2 pages, then per page: page, content, image.
    var totalObjects = 2 + pageCount * 3;
    text('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    function beginObj(n) { offsets[n] = pos; text(n + ' 0 obj\n'); }
    beginObj(1); text('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    var kids = pages.map(function (_, i) { return (3 + i * 3) + ' 0 R'; }).join(' ');
    beginObj(2); text('<< /Type /Pages /Kids [' + kids + '] /Count ' + pageCount + ' >>\nendobj\n');
    pages.forEach(function (p, i) {
      var pageObj = 3 + i * 3, contentObj = pageObj + 1, imageObj = pageObj + 2;
      var wPt = 595.28, hPt = Math.round(595.28 * p.height / p.width * 100) / 100;
      beginObj(pageObj);
      text('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + wPt + ' ' + hPt + '] /Resources << /XObject << /Im0 ' + imageObj + ' 0 R >> >> /Contents ' + contentObj + ' 0 R >>\nendobj\n');
      var content = 'q ' + wPt + ' 0 0 ' + hPt + ' 0 0 cm /Im0 Do Q';
      beginObj(contentObj);
      text('<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream\nendobj\n');
      beginObj(imageObj);
      text('<< /Type /XObject /Subtype /Image /Width ' + p.width + ' /Height ' + p.height +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + p.jpeg.length + ' >>\nstream\n');
      push(p.jpeg);
      text('\nendstream\nendobj\n');
    });
    var xrefPos = pos;
    text('xref\n0 ' + (totalObjects + 1) + '\n0000000000 65535 f \n');
    for (var n = 1; n <= totalObjects; n++) {
      text(String(offsets[n]).padStart(10, '0') + ' 00000 n \n');
    }
    text('trailer\n<< /Size ' + (totalObjects + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF');
    return new Blob(chunks, { type: 'application/pdf' });
  }

  async function compressPdf(blob, onProgress, grayscale) {
    if (!blob || !blob.size) return null;
    await preparePdfJs();
    var data = new Uint8Array(await blob.arrayBuffer());
    var pdf = await window.pdfjsLib.getDocument({ data: data }).promise;
    try {
      var pages = [];
      for (var n = 1; n <= pdf.numPages; n++) {
        var page = await pdf.getPage(n);
        var base = page.getViewport({ scale: 1 });
        var scale = Math.min(2.2, TARGET_WIDTH / base.width);
        var viewport = page.getViewport({ scale: scale });
        var canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        var ctx = canvas.getContext('2d', { alpha: false });
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: viewport }).promise;
        if (grayscale) {
          // Library printing is black-and-white; dropping colour is what
          // makes a big scanned note arrive in seconds.
          var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          var d = img.data;
          for (var px = 0; px < d.length; px += 4) {
            var g = (d[px] * 0.299 + d[px + 1] * 0.587 + d[px + 2] * 0.114) | 0;
            d[px] = d[px + 1] = d[px + 2] = g;
          }
          ctx.putImageData(img, 0, 0);
        }
        var jpegBlob = await canvasJpeg(canvas);
        pages.push({
          width: canvas.width, height: canvas.height,
          jpeg: new Uint8Array(await jpegBlob.arrayBuffer()),
        });
        canvas.width = canvas.height = 0;
        if (onProgress) onProgress(n, pdf.numPages);
        // Yield so the panel stays responsive while preparing in background.
        await new Promise(function (r) { setTimeout(r, 0); });
      }
      var out = buildPdf(pages);
      if (out.size >= blob.size * MIN_GAIN) return null; // already small
      return out;
    } finally {
      try { await pdf.destroy(); } catch (e) {}
    }
  }

  async function compressImage(blob) {
    if (!blob || !blob.size) return null;
    var bitmap = await createImageBitmap(blob);
    var scale = Math.min(1, TARGET_WIDTH / bitmap.width);
    if (scale >= 1 && blob.size < 600 * 1024) { bitmap.close(); return null; }
    var canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    var ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    var out = await canvasJpeg(canvas);
    return out.size < blob.size * MIN_GAIN ? out : null;
  }

  // Returns {blob, ext} for the small print copy, or null when the original
  // is already small enough / not compressible here.
  async function makePrintCopy(blob, ext, onProgress) {
    ext = String(ext || '').toLowerCase();
    try {
      if (ext === 'pdf') {
        var pdfOut = await compressPdf(blob, onProgress, false);
        if (pdfOut && pdfOut.size > 4.5 * 1024 * 1024) {
          var grayOut = await compressPdf(blob, onProgress, true);
          if (grayOut && grayOut.size < pdfOut.size) pdfOut = grayOut;
        }
        return pdfOut ? { blob: pdfOut, ext: 'pdf' } : null;
      }
      if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
        var imgOut = await compressImage(blob);
        return imgOut ? { blob: imgOut, ext: 'jpg' } : null;
      }
    } catch (e) { /* fall back to the original file */ }
    return null;
  }

  window.ZMPrintOptimize = { makePrintCopy: makePrintCopy, _buildPdf: buildPdf };
})();
