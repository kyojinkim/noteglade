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
    if version == 0 {
      try script("PRAGMA auto_vacuum = INCREMENTAL")
      try transaction {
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
            path TEXT NOT NULL, blob TEXT NOT NULL, pending INTEGER NOT NULL,
            PRIMARY KEY(scope, kind, item, path),
            FOREIGN KEY(scope, kind, item) REFERENCES items ON DELETE CASCADE,
            FOREIGN KEY(scope, blob) REFERENCES assets(scope, blob) ON DELETE CASCADE
          );
          CREATE INDEX blobOwners ON links(scope, blob);
          CREATE INDEX cacheExpiry ON items(pinned, lastUse);
          PRAGMA user_version = 1;
          """)
      }
    }
    // Early device builds created v1 before the durable deletion queue was added.
    // Preserve downloads and any cleanup already queued by an intermediate build.
    if version < 2 {
      try transaction {
        try script("""
          CREATE TABLE IF NOT EXISTS cleanup (
            scope INTEGER NOT NULL REFERENCES vaults ON DELETE CASCADE,
            operation TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL
          );
          PRAGMA user_version = 2;
          """)
      }
    }
    if version < 3 {
      try transaction {
        try script("""
          CREATE TABLE IF NOT EXISTS dashboardApprovals (
            scope INTEGER NOT NULL REFERENCES vaults ON DELETE CASCADE,
            item TEXT NOT NULL, path TEXT NOT NULL, digest TEXT NOT NULL, scripts TEXT NOT NULL,
            PRIMARY KEY(scope, item)
          );
          PRAGMA user_version = 3;
          """)
      }
    }
    // A path can pass to another file, so a link keeps the ID of its own.
    if version < 4 {
      do {
        try transaction {
          try script("ALTER TABLE links ADD COLUMN file TEXT; PRAGMA user_version = 4;")
        }
      } catch {
        // A full disk. This view in memory lets the older copies be read. A write fails until a later start has the space.
        try script("CREATE TEMP VIEW links AS SELECT *, NULL AS file FROM main.links")
      }
    }
  }
}
