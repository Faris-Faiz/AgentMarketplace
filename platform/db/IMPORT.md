# Import PostgreSQL v1 data into SQLite

Run this optional transfer from `platform/` with Node 24 and `psql` on `PATH`. The regular platform install and runtime use SQLite.

1. Stop the v1 API and any other PostgreSQL writers before the final import. Keep them stopped during cutover. Retain the source database and its backup until you have verified the SQLite deployment.
2. Set `SQLITE_PATH` to a new file on the host's persistent volume. Migrate it without seeding it. Keep the SQLite API stopped until the import finishes.

   ```sh
   export SQLITE_PATH=/absolute/persistent/path/marketplace.sqlite
   npm run db:migrate
   ```

3. Point libpq at the v1 source database and run the importer. Use a PostgreSQL account with read access to the v1 tables. Supply any password through a `PGPASSFILE` readable only by its owner (`chmod 600`), or use your existing libpq authentication and TLS settings.

   ```sh
   export PGHOST=source-db.example.com PGPORT=5432 PGDATABASE=marketplace PGUSER=marketplace_reader
   export PGPASSFILE=/absolute/private/path/marketplace.pgpass
   npm run db:import-postgres
   ```

4. Check the reported per-table counts. Start the SQLite API with the same `SQLITE_PATH` and verify that existing accounts and their listings, deals, and meetups load before routing traffic to it.

The importer reads all 15 v1 data tables in one repeatable-read, read-only PostgreSQL transaction and streams the rows into one SQLite transaction. It checks that the destination data tables are empty and validates row counts, foreign keys, and SQLite integrity before committing. A failed import rolls back the destination transaction. Retry with the same migrated file after fixing the error.

IDs, credential hashes and scope arrays, saved idempotency responses, approval holds, meetup history, notifications, and calendar outbox entries carry over. Requests with an existing deal are marked closed, and any other open negotiations or pending holds for those requests are retired. The original seeded seller agent profile gains permission to read its own meetup slots. Existing credentials keep their original expiration times. Timestamps use UTC with millisecond precision and JSON columns are stored as JSON text. Dates outside the four-digit UTC year range or source rows that violate destination constraints abort the import.

If the transfer fails, check the source connection with `psql` using the same libpq settings and verify that the source has the v1 schema and the destination has completed its SQLite migrations. Importer output reports only fixed diagnostics and per-table counts.
