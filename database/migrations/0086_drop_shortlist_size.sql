-- profiles.shortlist_size: written and read only by saveShortlistSize/loadShortlistSize, which nothing called once
-- scoring went to one statement over every open job (GET /profile's shortlist is the user's match count). The
-- lean-codebase audit found no other column, index, function or settings key without a reader.
alter table profiles drop column shortlist_size;
