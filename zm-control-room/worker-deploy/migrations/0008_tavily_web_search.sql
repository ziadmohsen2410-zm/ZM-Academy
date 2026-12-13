-- Register the optional Tavily general-web search adapter.
-- Execution additionally requires a server-side TAVILY_API_KEY and explicit TAVILY_ENABLED=true.
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','tavily-web-search','Tavily General Web Search',1);
