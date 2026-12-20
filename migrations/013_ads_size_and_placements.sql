-- Each paid ad carries its own card size (sm|md|lg) and the list of places it appears in.
-- An ad saved before this existed keeps both columns empty and falls back to the platform
-- default size and its old single placement, so nothing already published changes shape.
ALTER TABLE ads ADD COLUMN size TEXT;
ALTER TABLE ads ADD COLUMN placements TEXT;
