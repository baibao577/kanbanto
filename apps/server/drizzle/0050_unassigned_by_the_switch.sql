-- Whose a board's cards assigned to nobody are goes by the switch alone now (an Inbox's: always its person's), also where
-- they are the board's only person. So which cards are in a calendar changes with no change to a board: each board is
-- sent to Google again.
UPDATE "calendar_boards" SET "synced_seq" = NULL WHERE "synced_seq" IS NOT NULL;
