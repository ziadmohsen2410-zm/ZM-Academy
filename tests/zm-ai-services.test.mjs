import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ITEMS,
  SERVICES,
  getService,
  isQueryUsable,
  listServices,
  runService
} from "../zm-control-room/backend/services_catalog.js";

function stubFetch(responses) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (typeof next === "function") return next(String(url));
    return {
      ok: next.status === undefined || next.status < 400,
      status: next.status || 200,
      text: async () => next.body
    };
  };
  return { impl, calls };
}

test("the catalogue lists every service with plain metadata only", () => {
  const services = listServices();
  assert.equal(services.length, SERVICES.length);
  assert.equal(services.length >= 11, true);
  const ids = services.map((service) => service.id);
  for (const expected of ["wikipedia", "wikidata", "openlibrary", "arxiv", "crossref", "pubmed", "europepmc", "internetarchive", "currency", "iconify", "openfoodfacts"]) {
    assert.equal(ids.includes(expected), true, `${expected} missing`);
  }
  for (const service of services) {
    assert.deepEqual(Object.keys(service).sort(), ["category", "description", "id", "input", "name", "placeholder"]);
    assert.equal(service.name.length > 0, true);
    assert.equal(service.description.length > 0, true);
  }
  // Nothing executable or upstream-facing is handed to the app.
  assert.equal(JSON.stringify(services).includes("http"), false);
});

test("an unknown service is not resolved", () => {
  assert.equal(getService("nope"), null);
  assert.equal(getService(""), null);
  assert.equal(getService("wikipedia").id, "wikipedia");
});

test("queries are validated per input kind", () => {
  const search = getService("wikipedia");
  assert.equal(isQueryUsable(search, "a"), false);
  assert.equal(isQueryUsable(search, "اب"), true);
  const barcode = getService("openfoodfacts");
  assert.equal(isQueryUsable(barcode, "12345"), false);
  assert.equal(isQueryUsable(barcode, "3017620422003"), true);
  assert.equal(isQueryUsable(barcode, "3017-6204-2200-3"), true);
});

test("Wikipedia is asked in the requested language and its snippets lose their markup", async () => {
  const { impl, calls } = stubFetch([{
    body: JSON.stringify({ query: { search: [{ title: "فلسفة", snippet: "<span class=\"searchmatch\">فلسفة</span> هي دراسة" }] } })
  }]);
  const items = await runService(getService("wikipedia"), "فلسفة", { fetchImpl: impl, language: "ar" });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^https:\/\/ar\.wikipedia\.org\/w\/api\.php\?/);
  assert.match(calls[0], /srsearch=/);
  assert.equal(items[0].title, "فلسفة");
  assert.equal(items[0].subtitle.includes("<span"), false);
  assert.equal(items[0].url, "https://ar.wikipedia.org/wiki/%D9%81%D9%84%D8%B3%D9%81%D8%A9");
});

test("arXiv is read from its Atom feed and its entities are decoded", async () => {
  const body = `<?xml version="1.0"?><feed>
    <entry><id>http://arxiv.org/abs/2401.00001v1</id>
      <title>Logic &amp; Programming</title>
      <summary>A study of &lt;logic&gt; and its uses.</summary></entry>
  </feed>`;
  const { impl } = stubFetch([{ body }]);
  const items = await runService(getService("arxiv"), "logic", { fetchImpl: impl });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Logic & Programming");
  assert.match(items[0].subtitle, /<logic>/);
  assert.equal(items[0].url, "http://arxiv.org/abs/2401.00001v1");
});

test("Open Library, Crossref and Internet Archive keep their links", async () => {
  const openlibrary = await runService(getService("openlibrary"), "philosophy", {
    fetchImpl: stubFetch([{ body: JSON.stringify({ docs: [{ title: "A History of Western Philosophy", author_name: ["Bertrand Russell"], first_publish_year: 1945, key: "/works/OL1W" }] }) }]).impl
  });
  assert.equal(openlibrary[0].title, "A History of Western Philosophy");
  assert.match(openlibrary[0].subtitle, /Bertrand Russell/);
  assert.equal(openlibrary[0].url, "https://openlibrary.org/works/OL1W");

  const crossref = await runService(getService("crossref"), "logic", {
    fetchImpl: stubFetch([{ body: JSON.stringify({ message: { items: [{ title: ["Introduction"], DOI: "10.1/x", author: [{ given: "A", family: "B" }], issued: { "date-parts": [[2020]] } }] } }) }]).impl
  });
  assert.equal(crossref[0].url, "https://doi.org/10.1/x");
  assert.match(crossref[0].subtitle, /2020/);

  const archive = await runService(getService("internetarchive"), "philosophy", {
    fetchImpl: stubFetch([{ body: JSON.stringify({ response: { docs: [{ identifier: "abc", title: "Old Book", year: "1901", mediatype: "texts" }] } }) }]).impl
  });
  assert.equal(archive[0].url, "https://archive.org/details/abc");
  assert.match(archive[0].subtitle, /texts/);
});

test("PubMed asks for ids first and then for their summaries", async () => {
  const { impl, calls } = stubFetch([
    { body: JSON.stringify({ esearchresult: { idlist: ["111", "222"] } }) },
    { body: JSON.stringify({ result: { 111: { title: "First paper", source: "Lancet", pubdate: "2024", authors: [{ name: "A One" }] }, 222: { title: "Second paper", source: "BMJ", pubdate: "2023" } } }) }
  ]);
  const items = await runService(getService("pubmed"), "logic", { fetchImpl: impl });
  assert.equal(calls.length, 2);
  assert.match(calls[1], /id=111%2C222|id=111,222/);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, "First paper");
  assert.match(items[0].subtitle, /Lancet/);
  assert.equal(items[0].url, "https://pubmed.ncbi.nlm.nih.gov/111/");
});

test("currency rates put the currencies he cares about first and label the day", async () => {
  const { impl, calls } = stubFetch([{
    body: JSON.stringify({
      result: "success", base_code: "USD", time_last_update_utc: "Wed, 09 Dec 2026 00:02:32 +0000",
      rates: { USD: 1, EUR: 0.92, EGP: 53.98, JPY: 150, SAR: 3.75 }
    })
  }]);
  const items = await runService(getService("currency"), "usd", { fetchImpl: impl });
  assert.match(calls[0], /open\.er-api\.com\/v6\/latest\/USD$/);
  assert.match(items[0].title, /2026-12-09/);
  assert.equal(items[1].title, "USD ← EGP");
  assert.equal(items[1].subtitle, "53.98");
  assert.equal(items[2].title, "USD ← SAR");
  // The base currency is not quoted against itself.
  assert.equal(items.some((entry) => entry.title === "USD ← USD"), false);
});

test("a currency feed that answers with an error is not shown as rates", async () => {
  const { impl } = stubFetch([{ body: JSON.stringify({ result: "error", "error-type": "unsupported-code" }) }]);
  await assert.rejects(
    () => runService(getService("currency"), "XXX", { fetchImpl: impl }),
    (error) => error.code === "UPSTREAM_ERROR"
  );
});

test("icons and barcodes come back as usable links", async () => {
  const icons = await runService(getService("iconify"), "home", {
    fetchImpl: stubFetch([{ body: JSON.stringify({ icons: ["material-symbols:home", "mdi:home"] }) }]).impl
  });
  assert.equal(icons[0].title, "home");
  assert.equal(icons[0].url, "https://api.iconify.design/material-symbols/home.svg");

  const product = await runService(getService("openfoodfacts"), "3017620422003", {
    fetchImpl: stubFetch([{ body: JSON.stringify({ product: { product_name: "Nutella", brands: "Ferrero", code: "3017620422003", quantity: "400 g" } }) }]).impl
  });
  assert.equal(product[0].title, "Nutella");
  assert.match(product[0].subtitle, /Ferrero/);
  assert.equal(product[0].url, "https://world.openfoodfacts.org/product/3017620422003");

  const missing = await runService(getService("openfoodfacts"), "0000000000000", {
    fetchImpl: stubFetch([{ body: JSON.stringify({ status: 0 }) }]).impl
  });
  assert.deepEqual(missing, []);
});

test("an upstream that fails is reported by kind, never as a result", async () => {
  await assert.rejects(
    () => runService(getService("wikipedia"), "logic", { fetchImpl: stubFetch([{ status: 500, body: "boom" }]).impl }),
    (error) => error.code === "UPSTREAM_ERROR" && error.status === 500
  );
  await assert.rejects(
    () => runService(getService("wikipedia"), "logic", { fetchImpl: stubFetch([{ status: 429, body: "" }]).impl }),
    (error) => error.code === "UPSTREAM_RATE_LIMITED"
  );
  await assert.rejects(
    () => runService(getService("wikipedia"), "logic", { fetchImpl: async () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); } }),
    (error) => error.code === "UPSTREAM_TIMEOUT"
  );
  await assert.rejects(
    () => runService(getService("wikipedia"), "logic", { fetchImpl: stubFetch([{ body: "not json" }]).impl }),
    (error) => error.code === "UPSTREAM_BAD_BODY"
  );
});

test("a long answer is cut to a list the app can draw", async () => {
  const many = Array.from({ length: 40 }, (_, index) => ({ title: `Paper ${index}`, snippet: "" }));
  const items = await runService(getService("wikipedia"), "logic", {
    fetchImpl: stubFetch([{ body: JSON.stringify({ query: { search: many } }) }]).impl
  });
  assert.equal(items.length >= MAX_ITEMS, true);
  assert.equal(items.length <= 24, true);
});
