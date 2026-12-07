-- Register GDELT DOC 2.0 monitored-news search provider.
-- Public API; respect upstream rate limits and attribution.
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','gdelt-doc-api','GDELT News Search API',1);
