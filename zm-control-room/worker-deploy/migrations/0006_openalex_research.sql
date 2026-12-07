-- Add an independent open scholarly works index to research search.
-- Public API usage is subject to OpenAlex fair-use and rate limits.
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','openalex-public-api','OpenAlex Scholarly Works API',1);
