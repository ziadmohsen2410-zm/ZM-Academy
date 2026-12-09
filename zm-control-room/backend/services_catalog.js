// Keyless public services the app can call for free: no API key, no account,
// no card. Each entry knows how to build its request and how to read the answer,
// so adding a service is one entry here and nothing else changes.
//
// Verified against the live endpoints on 2026-12-09. Services that now demand an
// account or a key are deliberately absent (Open Food Facts search, Bing, Google
// Custom Search, Hugging Face, Mistral, DeepL); Open Food Facts stays only as a
// barcode lookup, which is still open. GDELT is out for a different reason: it
// throttles a shared address to one request every five seconds and answered 429
// on every call from the Worker's egress, so it would only ever show an error.

export const SERVICE_TIMEOUT_MS = 9000;
export const MAX_ITEMS = 10;
const MAX_BODY_BYTES = 400000;
const USER_AGENT = "ZM-AI/1.0 (services center; +https://zm-ai-control-room.ziadmohsen4567.workers.dev)";

function fail(code, status = null, detail = "") {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  error.detail = String(detail).slice(0, 200);
  return error;
}

function plain(value, max = 300) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function text(value, max = 300) {
  return plain(String(value === null || value === undefined ? "" : value).replace(/<[^>]*>/g, " "), max);
}

function decodeXml(value) {
  return String(value || "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, "&");
}

function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    throw fail("UPSTREAM_BAD_BODY");
  }
}

function item(title, subtitle, url, extra = {}) {
  return {
    title: plain(title, 220),
    subtitle: plain(subtitle, 320),
    url: String(url || "").slice(0, 500),
    ...extra
  };
}

async function getText(fetchImpl, url, timeoutMs) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { accept: "application/json, text/xml, text/plain", "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    throw fail(error && (error.name === "TimeoutError" || error.name === "AbortError") ? "UPSTREAM_TIMEOUT" : "UPSTREAM_UNREACHABLE");
  }
  if (response.status === 429) throw fail("UPSTREAM_RATE_LIMITED", 429);
  if (!response.ok) throw fail("UPSTREAM_ERROR", response.status);
  const raw = await response.text();
  if (raw.length > MAX_BODY_BYTES) throw fail("UPSTREAM_TOO_LARGE");
  return raw;
}

function wikiUrl(language, title) {
  return `https://${language}.wikipedia.org/wiki/${encodeURIComponent(String(title).replace(/ /g, "_"))}`;
}

// --- Wikipedia -------------------------------------------------------------
const wikipedia = {
  id: "wikipedia",
  name: "ويكيبيديا",
  description: "مقالات الموسوعة الحرة بالعربي، وإنجليزي لو العربي مفيش",
  category: "معرفة",
  input: "search",
  placeholder: "اكتب موضوع: فلسفة، منطق، ذكاء اصطناعي",
  build: (query, ctx) => {
    const url = new URL(`https://${ctx.language}.wikipedia.org/w/api.php`);
    url.search = new URLSearchParams({
      action: "query", list: "search", srsearch: query,
      srlimit: String(MAX_ITEMS), format: "json", utf8: "1"
    }).toString();
    return url.toString();
  },
  parse: (raw, ctx) => {
    const payload = parseJson(raw);
    const rows = (payload && payload.query && payload.query.search) || [];
    return rows.map((row) => item(row.title, text(row.snippet, 320), wikiUrl(ctx.language, row.title)));
  }
};

// --- Wikidata --------------------------------------------------------------
const wikidata = {
  id: "wikidata",
  name: "ويكيداتا",
  description: "تعريفات قصيرة لأي شخص أو مكان أو مفهوم",
  category: "معرفة",
  input: "search",
  placeholder: "اسم شخص أو مكان أو مفهوم",
  build: (query, ctx) => {
    const url = new URL("https://www.wikidata.org/w/api.php");
    url.search = new URLSearchParams({
      action: "wbsearchentities", search: query, language: ctx.language,
      uselang: ctx.language, format: "json", limit: String(MAX_ITEMS)
    }).toString();
    return url.toString();
  },
  parse: (raw) => {
    const payload = parseJson(raw);
    const rows = (payload && payload.search) || [];
    return rows.map((row) => item(row.label || row.id, row.description || "", row.concepturi || ""));
  }
};

// --- Open Library ----------------------------------------------------------
const openlibrary = {
  id: "openlibrary",
  name: "كتب",
  description: "ملايين الكتب من Open Library بمؤلفيها وسنة النشر",
  category: "كتب وأبحاث",
  input: "search",
  placeholder: "اسم كتاب أو مؤلف",
  build: (query) => {
    const url = new URL("https://openlibrary.org/search.json");
    url.search = new URLSearchParams({
      q: query, limit: String(MAX_ITEMS), fields: "title,author_name,first_publish_year,key"
    }).toString();
    return url.toString();
  },
  parse: (raw) => {
    const payload = parseJson(raw);
    const rows = (payload && payload.docs) || [];
    return rows.map((row) => {
      const authors = Array.isArray(row.author_name) ? row.author_name.slice(0, 2).join("، ") : "";
      const year = row.first_publish_year ? String(row.first_publish_year) : "";
      return item(row.title, [authors, year].filter(Boolean).join(" — "), row.key ? `https://openlibrary.org${row.key}` : "");
    });
  }
};

// --- arXiv -----------------------------------------------------------------
const arxiv = {
  id: "arxiv",
  name: "أبحاث arXiv",
  description: "أوراق علمية في الرياضيات والفيزياء والحاسوب",
  category: "كتب وأبحاث",
  input: "search",
  placeholder: "موضوع البحث بالإنجليزي، مثال: logic programming",
  build: (query) => {
    const url = new URL("https://export.arxiv.org/api/query");
    url.search = new URLSearchParams({
      search_query: `all:${query}`, max_results: String(MAX_ITEMS), sortBy: "relevance"
    }).toString();
    return url.toString();
  },
  parse: (raw) => {
    const entries = String(raw).split("<entry>").slice(1);
    return entries.map((entry) => {
      const title = decodeXml((entry.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "");
      const summary = decodeXml((entry.match(/<summary>([\s\S]*?)<\/summary>/) || [])[1] || "");
      const link = decodeXml((entry.match(/<id>([\s\S]*?)<\/id>/) || [])[1] || "");
      return item(title, summary, link);
    });
  }
};

// --- Crossref --------------------------------------------------------------
const crossref = {
  id: "crossref",
  name: "أبحاث Crossref",
  description: "مراجع علمية برقم DOI ومعلومات النشر",
  category: "كتب وأبحاث",
  input: "search",
  placeholder: "عنوان بحث أو موضوع بالإنجليزي",
  build: (query) => {
    const url = new URL("https://api.crossref.org/works");
    url.search = new URLSearchParams({
      query, rows: String(MAX_ITEMS), select: "title,DOI,author,issued"
    }).toString();
    return url.toString();
  },
  parse: (raw) => {
    const payload = parseJson(raw);
    const rows = (payload && payload.message && payload.message.items) || [];
    return rows.map((row) => {
      const title = Array.isArray(row.title) ? row.title[0] : row.title;
      const authors = Array.isArray(row.author)
        ? row.author.slice(0, 2).map((person) => [person.given, person.family].filter(Boolean).join(" ")).join("، ")
        : "";
      const year = row.issued && Array.isArray(row.issued["date-parts"]) && row.issued["date-parts"][0]
        ? String(row.issued["date-parts"][0][0] || "")
        : "";
      return item(title, [authors, year].filter(Boolean).join(" — "), row.DOI ? `https://doi.org/${row.DOI}` : "");
    });
  }
};

// --- PubMed (two steps: ids, then summaries) -------------------------------
const pubmed = {
  id: "pubmed",
  name: "أبحاث طبية PubMed",
  description: "أبحاث الطب والعلوم الحيوية من مكتبة الطب الأمريكية",
  category: "كتب وأبحاث",
  input: "search",
  placeholder: "موضوع طبي بالإنجليزي",
  build: (query) => {
    const url = new URL("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi");
    url.search = new URLSearchParams({
      db: "pubmed", term: query, retmode: "json", retmax: String(MAX_ITEMS), sort: "relevance"
    }).toString();
    return url.toString();
  },
  parse: (raw) => {
    const payload = parseJson(raw);
    const ids = (payload && payload.esearchresult && payload.esearchresult.idlist) || [];
    return ids.map((id) => item(`PubMed ${id}`, "", `https://pubmed.ncbi.nlm.nih.gov/${id}/`));
  },
  fetch: async (fetchImpl, query, ctx, timeoutMs) => {
    const ids = pubmed.parse(await getText(fetchImpl, pubmed.build(query, ctx), timeoutMs));
    if (!ids.length) return [];
    const url = new URL("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi");
    url.search = new URLSearchParams({
      db: "pubmed", id: ids.map((entry) => entry.title.replace("PubMed ", "")).join(","), retmode: "json"
    }).toString();
    const payload = parseJson(await getText(fetchImpl, url.toString(), timeoutMs));
    const result = (payload && payload.result) || {};
    return ids.map((entry) => {
      const id = entry.title.replace("PubMed ", "");
      const row = result[id] || {};
      const authors = Array.isArray(row.authors)
        ? row.authors.slice(0, 2).map((person) => person.name).filter(Boolean).join("، ")
        : "";
      return item(row.title || `PubMed ${id}`, [authors, row.source, row.pubdate].filter(Boolean).join(" — "), entry.url);
    });
  }
};

// --- Europe PMC ------------------------------------------------------------
const europepmc = {
  id: "europepmc",
  name: "أبحاث Europe PMC",
  description: "أبحاث في الطب وعلوم الحياة مع ملخصات",
  category: "كتب وأبحاث",
  input: "search",
  placeholder: "موضوع بالإنجليزي",
  build: (query) => {
    const url = new URL("https://www.ebi.ac.uk/europepmc/webservices/rest/search");
    url.search = new URLSearchParams({
      query, format: "json", pageSize: String(MAX_ITEMS), resultType: "lite"
    }).toString();
    return url.toString();
  },
  parse: (raw) => {
    const payload = parseJson(raw);
    const rows = (payload && payload.resultList && payload.resultList.result) || [];
    return rows.map((row) => {
      const id = row.pmid || row.id;
      const link = row.pmid
        ? `https://europepmc.org/article/MED/${row.pmid}`
        : row.doi ? `https://doi.org/${row.doi}` : "";
      const meta = [row.authorString, row.journalTitle, row.pubYear].filter(Boolean).join(" — ");
      return item(row.title || `Europe PMC ${id || ""}`, meta, link);
    });
  }
};

// --- Internet Archive ------------------------------------------------------
const internetarchive = {
  id: "internetarchive",
  name: "أرشيف الإنترنت",
  description: "كتب وصور وتسجيلات محفوظة في أرشيف الإنترنت",
  category: "أرشيف",
  input: "search",
  placeholder: "كلمة أو موضوع بالإنجليزي",
  build: (query) => {
    const url = new URL("https://archive.org/advancedsearch.php");
    url.search = new URLSearchParams({
      q: query, rows: String(MAX_ITEMS), page: "1", output: "json"
    }).toString();
    url.search += "&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=year&fl%5B%5D=creator&fl%5B%5D=mediatype";
    return url.toString();
  },
  parse: (raw) => {
    const payload = parseJson(raw);
    const rows = (payload && payload.response && payload.response.docs) || [];
    return rows.map((row) => {
      const creator = Array.isArray(row.creator) ? row.creator[0] : row.creator;
      return item(
        row.title || row.identifier,
        [creator, row.year, row.mediatype].filter(Boolean).join(" — "),
        row.identifier ? `https://archive.org/details/${row.identifier}` : ""
      );
    });
  }
};

// --- Currency (open.er-api.com) -------------------------------------------
// ECB-based feeds such as Frankfurter carry 30 currencies and no EGP, which is
// the first rate an Egyptian user looks for. This feed is keyless, daily, and
// covers 166 currencies including EGP, SAR, AED and KWD.
const currency = {
  id: "currency",
  name: "أسعار العملات",
  description: "سعر أي عملة مقابل عملة تختارها، بتحديث يومي",
  category: "أدوات يومية",
  input: "search",
  placeholder: "كود العملة: USD أو EGP أو EUR",
  build: (query) => {
    const base = /^[A-Za-z]{3}$/.test(String(query).trim()) ? String(query).trim().toUpperCase() : "USD";
    return `https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`;
  },
  parse: (raw) => {
    const payload = parseJson(raw);
    if (payload.result && payload.result !== "success") throw fail("UPSTREAM_ERROR", 502);
    const base = payload.base_code || "USD";
    const rates = payload.rates || {};
    const wanted = ["EGP", "SAR", "AED", "KWD", "QAR", "JOD", "USD", "EUR", "GBP", "TRY"];
    const ordered = wanted.filter((code) => code !== base && rates[code] !== undefined);
    for (const code of Object.keys(rates)) {
      if (ordered.length >= MAX_ITEMS) break;
      if (code !== base && !ordered.includes(code)) ordered.push(code);
    }
    const stamp = new Date(String(payload.time_last_update_utc || ""));
    const day = Number.isNaN(stamp.getTime()) ? "" : stamp.toISOString().slice(0, 10);
    return [
      item(`أسعار يوم ${day}`.trim(), `الأساس ${base}`, "", { meta: { base, updated: payload.time_last_update_utc } }),
      ...ordered.slice(0, MAX_ITEMS).map((code) =>
        item(`${base} ← ${code}`, String(rates[code]), "", { meta: { code, rate: rates[code] } }))
    ];
  }
};

// --- Iconify (icons) -------------------------------------------------------
const iconify = {
  id: "iconify",
  name: "أيقونات",
  description: "أيقونات جاهزة للاستخدام في التصميم",
  category: "أدوات يومية",
  input: "search",
  placeholder: "اسم الأيقونة بالإنجليزي، مثال: home",
  build: (query) => {
    const url = new URL("https://api.iconify.design/search");
    url.search = new URLSearchParams({ query, limit: "24" }).toString();
    return url.toString();
  },
  parse: (raw) => {
    const payload = parseJson(raw);
    const icons = Array.isArray(payload && payload.icons) ? payload.icons : [];
    return icons.slice(0, 24).map((icon) => {
      const [prefix, ...rest] = String(icon).split(":");
      return item(rest.join(":"), prefix, `https://api.iconify.design/${prefix}/${rest.join(":")}.svg`);
    });
  }
};

// --- Open Food Facts (barcode only; search now needs an account) -----------
const openfoodfacts = {
  id: "openfoodfacts",
  name: "منتج بالباركود",
  description: "بيانات منتج غذائي من باركوده",
  category: "أدوات يومية",
  input: "barcode",
  placeholder: "رقم الباركود على العلبة",
  build: (query) => {
    const code = String(query).replace(/[^0-9]/g, "").slice(0, 14);
    return `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json` +
      "?fields=product_name,brands,quantity,code,nutriscore_grade,ingredients_text_ar,ingredients_text";
  },
  parse: (raw) => {
    const payload = parseJson(raw);
    const product = payload && payload.product;
    if (!product) return [];
    const ingredients = text(product.ingredients_text_ar || product.ingredients_text || "", 320);
    return [item(
      product.product_name || `منتج ${product.code || ""}`,
      [product.brands, product.quantity, product.nutriscore_grade ? `Nutri-Score ${String(product.nutriscore_grade).toUpperCase()}` : ""]
        .filter(Boolean).join(" — "),
      product.code ? `https://world.openfoodfacts.org/product/${product.code}` : "",
      ingredients ? { meta: { ingredients } } : {}
    )];
  }
};

export const SERVICES = [
  wikipedia, wikidata, openlibrary, arxiv, crossref, pubmed, europepmc,
  internetarchive, currency, iconify, openfoodfacts
];

export function listServices() {
  return SERVICES.map(({ id, name, description, category, input, placeholder }) => ({
    id, name, description, category, input, placeholder
  }));
}

export function getService(id) {
  const wanted = String(id || "").trim();
  return SERVICES.find((service) => service.id === wanted) || null;
}

export function isQueryUsable(service, query) {
  const value = String(query || "").trim();
  if (service.input === "barcode") return /^[0-9]{6,14}$/.test(value.replace(/[^0-9]/g, ""));
  return value.length >= 2;
}

export async function runService(service, query, { fetchImpl = fetch, language = "ar", timeoutMs = SERVICE_TIMEOUT_MS } = {}) {
  const ctx = { language: language === "en" ? "en" : "ar" };
  const value = String(query || "").trim();
  const items = typeof service.fetch === "function"
    ? await service.fetch(fetchImpl, value, ctx, timeoutMs)
    : service.parse(await getText(fetchImpl, service.build(value, ctx), timeoutMs), ctx);
  return (Array.isArray(items) ? items : [])
    .filter((entry) => entry && (entry.title || entry.url))
    .slice(0, Math.max(MAX_ITEMS, 24));
}
