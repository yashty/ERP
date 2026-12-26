# 0012. Masters and Excel import

**Status:** Accepted with Phase 2, or revisit then.

## Masters

- **Switched off, never deleted.** Old documents will refer to customers, items and units.
- **Names are unique** within a company, ignoring capitals. So are item codes and barcodes.
- **One party can be both customer and supplier.** Contact details sit on the party.
- **Prices:** each item has one standard sale price. A price list holds only the prices that differ.
- **One GST registration for a company,** without start and end dates. Several registrations need
  separate books for each state, which is a later decision.
- **No GST rate or tax category yet.** The official rate notifications could not be opened, and the
  brief forbids coding unverified tax rules. Items hold their HSN code.
- **Left for the phase that uses them:** PAN (Phase 4, TDS), supplier bank details (Phase 3, with
  approvals), reorder levels (Phase 4). So nothing here needs field encryption yet. Overseas parties
  are not supported.
- **Search** looks through the company's own rows without a text index, because PostgreSQL does not
  use such an index under row-level security here. Measured in Phase 7: fast enough, see [0020](0020-load-and-restore.md).

## Import

1. The API reads the file (at most 5 MB, 5,000 rows) into `import_row`. It checks the unpacked size
   before opening it, so a small file cannot unpack into a huge one. The file itself is not kept,
   so no file storage is needed yet.
2. The person matches the columns; common titles, including Tally's and Hindi ones, are guessed.
3. Every row is checked with the same rules as the form. Rows can be fixed or skipped.
4. After confirmation a background job checks the rows and the person's rights again, then writes
   **all rows or none** in one transaction. If something changed meanwhile, it writes nothing and
   goes back to step 3.
5. The rows are deleted when the import finishes or is cancelled. Abandoned imports keep theirs
   until someone cancels them; a retention job comes in Phase 7.

An existing name or code is a problem unless the person chooses to update existing records. An empty
cell then leaves the old value as it is.

Not included: price lists, opening balances (Phase 3) and opening stock (Phase 4). Column titles
in templates and exports are in English.

**New dependency:** `exceljs`, approved in Phase 0. Two of its indirect packages (`unzipper`, `uuid`)
are forced to newer versions without known vulnerabilities.
