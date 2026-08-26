import { createApp } from "./app.js";
import { getDatabase, migrate } from "./db/index.js";
import { consoleLogger } from "./logging/logger.js";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const port = Number(process.env.PORT ?? 3001);
const database = getDatabase();
migrate(database);
const app = createApp({ database, logger: consoleLogger });

if (process.env.NODE_ENV === "production") {
  const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
  const staticDirectory = path.resolve(currentDirectory, "../../../dist");
  app.use(express.static(staticDirectory));
  app.get("*", (_request, response) => response.sendFile(path.join(staticDirectory, "index.html")));
}

app.listen(port, () => {
  consoleLogger.info({ event: "server.started", port });
});
