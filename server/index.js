/* Servidor para rodar no computador. Na Vercel quem entra é api/index.js. */
const fs = require("fs");
const path = require("path");
const express = require("express");
const app = require("./app");
const store = require("./store");

const PORT = process.env.PORT || 3001;
const CLIENT_DIST = path.join(__dirname, "..", "client", "dist");

if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(CLIENT_DIST, "index.html"));
  });
}

if (!process.env.PIN_ELA || !process.env.PIN_ELE) {
  console.warn("Faltam PIN_ELA e PIN_ELE no arquivo .env (veja .env.example).");
}

app.listen(PORT, () => {
  console.log(`API em http://localhost:${PORT} (lista guardada em: ${store.kind})`);
});
