-- NVIDIA NIM, used only when NVIDIA_API_KEY is set on the Worker.
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','nvidia','NVIDIA NIM',1);
