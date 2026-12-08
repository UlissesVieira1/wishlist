const express = require("express");
const crypto = require("crypto");
const store = require("./store");
const { scrapeProduct } = require("./scrape");

const PIN_ELA = String(process.env.PIN_ELA || "").trim();
const PIN_ELE = String(process.env.PIN_ELE || "").trim();
// Na Vercel cada acesso pode cair num servidor diferente: a chave precisa vir das configurações.
const SECRET = process.env.SESSION_SECRET || (process.env.VERCEL ? "" : crypto.randomBytes(32).toString("hex"));
const SESSION_DAYS = 180;
const MAX_WRONG_PINS = 10;
const WRONG_PIN_WINDOW = 15 * 60;

/* ---------- login sem memória: o próprio token diz quem é, assinado ---------- */

function sign(payload) {
  return crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
}

function makeToken(role) {
  const payload = Buffer.from(
    JSON.stringify({ r: role, e: Date.now() + SESSION_DAYS * 86400000 })
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function readToken(token) {
  const [payload, signature] = String(token || "").split(".");
  if (!payload || !signature || !SECRET) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!["ela", "ele"].includes(data.r) || Date.now() > data.e) return null;
    return data.r;
  } catch {
    return null;
  }
}

function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const role = readToken(header.replace("Bearer ", "").trim());
  if (!role) {
    return res.status(401).json({ error: "Entre de novo com o PIN." });
  }
  req.role = role;
  next();
}

function clientIp(req) {
  return String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "?")
    .split(",")[0]
    .trim();
}

/* ---------- presentes ---------- */

function publicItem(item, role) {
  const out = {
    id: item.id,
    title: item.title,
    url: item.url || "",
    price: item.price || "",
    notes: item.notes || "",
    imageUrl: item.imageUrl || "",
    images: Array.isArray(item.images) ? item.images : item.imageUrl ? [item.imageUrl] : [],
    brand: item.brand || "",
    store: item.store || "",
    size: item.size || "",
    priority: item.priority || "gostaria",
    category: item.category || "Outro",
    createdAt: item.createdAt,
  };
  // a reserva é segredo: só ele recebe essa informação
  if (role === "ele") {
    out.reserved = Boolean(item.reserved);
  }
  return out;
}

/* foto: link https ou foto enviada do celular (já reduzida no navegador) */
function cleanImage(value) {
  const text = String(value || "").trim();
  if (/^https?:\/\/\S+$/i.test(text)) return text;
  if (/^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(text) && text.length < 1_500_000) return text;
  return "";
}

/* galeria: até 12 fotos, no máximo 3 enviadas do celular (pesam mais) */
function cleanImages(list, cover) {
  const out = [];
  let uploads = 0;
  for (const raw of [cover, ...(Array.isArray(list) ? list : [])]) {
    const src = cleanImage(raw);
    if (!src || out.includes(src)) continue;
    if (src.startsWith("data:")) {
      if (uploads >= 3) continue;
      uploads += 1;
    }
    out.push(src);
    if (out.length >= 12) break;
  }
  return out;
}

const needsSize = (category) => category === "Roupa";
const cleanSize = (value) => String(value || "").trim().slice(0, 20);

const PRIORITY_ORDER = { "quero muito": 0, gostaria: 1, "se der": 2 };

/* erros de rotas async chegam ao express */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "4mb" }));

app.post(
  "/api/login",
  wrap(async (req, res) => {
    if (!PIN_ELA || !PIN_ELE || !SECRET) {
      return res
        .status(500)
        .json({ error: "O site ainda não está configurado (faltam PIN_ELA, PIN_ELE ou SESSION_SECRET)." });
    }
    const ipKey = `pin:${clientIp(req)}`;
    const pin = String(req.body?.pin || "").trim();
    let role = null;
    if (pin === PIN_ELA) role = "ela";
    if (pin === PIN_ELE) role = "ele";
    if (!role) {
      const wrong = await store.hit(ipKey, WRONG_PIN_WINDOW);
      if (wrong > MAX_WRONG_PINS) {
        return res.status(429).json({ error: "Muitas tentativas. Espere 15 minutos." });
      }
      return res.status(401).json({ error: "PIN errado." });
    }
    await store.clearHits(ipKey);
    res.json({ token: makeToken(role), role });
  })
);

app.get("/api/me", auth, (req, res) => {
  res.json({ role: req.role });
});

app.post("/api/preview", auth, async (req, res) => {
  if (req.role !== "ela") {
    return res.status(403).json({ error: "Só ela lê o link da loja." });
  }
  try {
    const product = await scrapeProduct(req.body?.url);
    res.json(product);
  } catch (err) {
    const status = err.status || (err.name === "TimeoutError" ? 422 : 500);
    const message =
      err.name === "TimeoutError" ? "A loja demorou demais para responder." : err.message;
    res.status(status).json({ error: message || "Não consegui ler esse link." });
  }
});

app.get(
  "/api/items",
  auth,
  wrap(async (req, res) => {
    const items = (await store.list()).sort((a, b) => {
      const pa = PRIORITY_ORDER[a.priority] ?? 9;
      const pb = PRIORITY_ORDER[b.priority] ?? 9;
      if (pa !== pb) return pa - pb;
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
    res.json(items.map((item) => publicItem(item, req.role)));
  })
);

app.post(
  "/api/items",
  auth,
  wrap(async (req, res) => {
    if (req.role !== "ela") {
      return res.status(403).json({ error: "Só ela adiciona itens." });
    }
    const title = String(req.body?.title || "").trim();
    if (!title) {
      return res.status(400).json({ error: "Diga o nome do produto." });
    }
    const item = {
      id: crypto.randomUUID(),
      title,
      url: String(req.body?.url || "").trim(),
      price: String(req.body?.price || "").trim(),
      notes: String(req.body?.notes || "").trim(),
      imageUrl: cleanImage(req.body?.imageUrl),
      images: cleanImages(req.body?.images, req.body?.imageUrl),
      brand: String(req.body?.brand || "").trim(),
      store: String(req.body?.store || "").trim(),
      priority: PRIORITY_ORDER[req.body?.priority] !== undefined ? req.body.priority : "gostaria",
      category: String(req.body?.category || "Outro").trim(),
      size: cleanSize(req.body?.size),
      reserved: false,
      createdAt: new Date().toISOString(),
    };
    if (needsSize(item.category) && !item.size) {
      return res.status(400).json({ error: "Diga o tamanho da roupa." });
    }
    if (!needsSize(item.category)) item.size = "";
    await store.put(item);
    res.status(201).json(publicItem(item, req.role));
  })
);

app.patch(
  "/api/items/:id",
  auth,
  wrap(async (req, res) => {
    const item = await store.get(req.params.id);
    if (!item) return res.status(404).json({ error: "Item não encontrado." });

    if (req.role === "ele") {
      if (typeof req.body?.reserved === "boolean") {
        item.reserved = req.body.reserved;
        await store.put(item);
        return res.json(publicItem(item, req.role));
      }
      return res.status(403).json({ error: "Você só pode reservar itens." });
    }

    const fields = ["title", "url", "price", "notes", "brand", "store", "category"];
    for (const field of fields) {
      if (req.body[field] !== undefined) {
        item[field] = String(req.body[field]).trim();
      }
    }
    if (req.body.imageUrl !== undefined) {
      item.imageUrl = cleanImage(req.body.imageUrl);
    }
    if (req.body.images !== undefined) {
      item.images = cleanImages(req.body.images, item.imageUrl);
    }
    if (PRIORITY_ORDER[req.body.priority] !== undefined) {
      item.priority = req.body.priority;
    }
    if (req.body.size !== undefined) {
      item.size = cleanSize(req.body.size);
    }
    if (!item.title) {
      return res.status(400).json({ error: "Diga o nome do produto." });
    }
    if (needsSize(item.category) && !item.size) {
      return res.status(400).json({ error: "Diga o tamanho da roupa." });
    }
    if (!needsSize(item.category)) item.size = "";
    await store.put(item);
    res.json(publicItem(item, req.role));
  })
);

app.delete(
  "/api/items/:id",
  auth,
  wrap(async (req, res) => {
    if (req.role !== "ela") {
      return res.status(403).json({ error: "Só ela remove itens." });
    }
    const removed = await store.remove(req.params.id);
    if (!removed) {
      return res.status(404).json({ error: "Item não encontrado." });
    }
    res.json({ ok: true });
  })
);

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Rota não encontrada." });
});

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "O servidor tropeçou. Tente de novo." });
});

module.exports = app;
