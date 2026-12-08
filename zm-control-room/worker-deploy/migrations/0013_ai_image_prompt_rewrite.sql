-- The English prompt the image request was rewritten into, kept next to the
-- request so a bad picture can be traced to the words that produced it.
ALTER TABLE ai_requests ADD COLUMN image_prompt_rewrite TEXT;
