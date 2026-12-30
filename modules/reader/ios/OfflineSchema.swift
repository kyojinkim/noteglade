extension OfflineDatabase {
  func prepareSchema() throws {
    let version = try integer("PRAGMA user_version")
    guard version <= 4 else { throw OfflineFailure.newerSchema }
    try script("""
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;
      PRAGMA temp_store = MEMORY;
      PRAGMA synchronous = FULL;
      """)
    if version == 0 { try script("PRAGMA auto_vacuum = INCREMENTAL") }
    // All of it or nothing. A full disk must not leave a library that has only some of its tables.
    if version < 3 {
      try transaction(growing: version == 0) {
        if version == 0 {
          try script("""
            CREATE TABLE vaults (
              scope INTEGER PRIMARY KEY, base TEXT NOT NULL, account TEXT NOT NULL, vault TEXT NOT NULL,
              name TEXT NOT NULL, UNIQUE(base, account, vault)
            );
            CREATE TABLE items (
              scope INTEGER NOT NULL REFERENCES vaults ON DELETE CASCADE,
              kind TEXT NOT NULL, item TEXT NOT NULL, path TEXT NOT NULL, entry TEXT NOT NULL,
              body TEXT, bodySize INTEGER NOT NULL, searchable TEXT NOT NULL,
              checkedAt INTEGER NOT NULL, lastUse INTEGER NOT NULL, pinned INTEGER NOT NULL,
              partial INTEGER NOT NULL, pending INTEGER NOT NULL,
              PRIMARY KEY(scope, kind, item)
            );
            CREATE TABLE assets (
              scope INTEGER NOT NULL REFERENCES vaults ON DELETE CASCADE,
              blob TEXT NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL,
              kind TEXT NOT NULL, data BLOB NOT NULL, UNIQUE(scope, blob)
            );
            CREATE TABLE links (
              scope INTEGER NOT NULL, kind TEXT NOT NULL, item TEXT NOT NULL,
              path TEXT NOT NULL, blob TEXT NOT NULL, pending INTEGER NOT NULL, file TEXT,
              PRIMARY KEY(scope, kind, item, path),
              FOREIGN KEY(scope, kind, item) REFERENCES items ON DELETE CASCADE,
              FOREIGN KEY(scope, blob) REFERENCES assets(scope, blob) ON DELETE CASCADE
            );
            CREATE INDEX blobOwners ON links(scope, blob);
            CREATE INDEX cacheExpiry ON items(pinned, lastUse);
            """)
        }
        // Early device builds had fewer tables. Preserve downloads and any cleanup already queued by them.
        try script("""
          CREATE TABLE IF NOT EXISTS cleanup (
            scope INTEGER NOT NULL REFERENCES vaults ON DELETE CASCADE,
            operation TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS dashboardApprovals (
            scope INTEGER NOT NULL REFERENCES vaults ON DELETE CASCADE,
            item TEXT NOT NULL, path TEXT NOT NULL, digest TEXT NOT NULL, scripts TEXT NOT NULL,
            PRIMARY KEY(scope, item)
          );
          PRAGMA user_version = \(version == 0 ? 4 : 3);
          """)
      }
    }
    // A path can pass to another file, so a link keeps the ID of its own.
    if version > 0 && version < 4 {
      do {
        try transaction(growing: true) {
          try script("ALTER TABLE links ADD COLUMN file TEXT; PRAGMA user_version = 4;")
        }
      } catch {
        full = outOfSpace(error)
        // A full disk. This view in memory lets the older copies be read. A write fails until a later start has the space.
        try script("CREATE TEMP VIEW links AS SELECT *, NULL AS file FROM main.links")
      }
    }
  }
}
