import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const port = Number(process.env.PORT ?? 3001);

app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));

app.get("/api/health", (_request, response) => {
  response.json({ status: "ok" });
});

if (process.env.NODE_ENV === "production") {
  const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
  const staticDirectory = path.resolve(currentDirectory, "../../../dist");
  app.use(express.static(staticDirectory));
  app.get("*", (_request, response) => response.sendFile(path.join(staticDirectory, "index.html")));
}

app.listen(port, () => {
  console.log(JSON.stringify({ event: "server.started", port }));
});

