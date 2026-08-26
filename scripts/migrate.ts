import { closeDatabase, createDatabase } from "../src/server/db/database.js";
import { migrate } from "../src/server/db/migrate.js";

const database = createDatabase();
try {
  migrate(database);
  console.log("Database migrations complete.");
} finally {
  closeDatabase(database);
}
