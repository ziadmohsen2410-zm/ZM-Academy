-- Two more official providers, used only when their key is set on the Worker.
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','google-ai-studio','Google AI Studio',1);
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','groq','Groq',1);
