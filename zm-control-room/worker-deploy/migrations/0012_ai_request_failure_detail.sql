-- Why a request failed, kept on the server only. The app never sees it: it gets
-- one plain Arabic line. This is for whoever fixes the stack.
ALTER TABLE ai_requests ADD COLUMN error_detail TEXT;
