/*
 * Onde a lista fica guardada.
 * - Na Vercel: Redis da Upstash (variáveis criadas pela integração da Vercel).
 * - No computador: o arquivo server/data/wishlist.json, como antes.
 * Cada presente fica guardado separado, para uma foto grande não pesar nos outros.
 */
const fs = require("fs");
const path = require("path");

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const ITEMS_KEY = "wishlist:items";

/* ---------- Redis (Upstash, pela API REST: não precisa de biblioteca) ---------- */

async function redis(...command) {
  const res = await fetch(REDIS_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    throw new Error(`Redis: ${data.error || res.status}`);
  }
  return data.result;
}

const redisStore = {
  kind: "redis",
  async list() {
    const flat = (await redis("HGETALL", ITEMS_KEY)) || [];
    const items = [];
    for (let i = 1; i < flat.length; i += 2) {
      try {
        items.push(JSON.parse(flat[i]));
      } catch {
        /* item corrompido: ignora */
      }
    }
    return items;
  },
  async get(id) {
    const raw = await redis("HGET", ITEMS_KEY, id);
    return raw ? JSON.parse(raw) : null;
  },
  async put(item) {
    await redis("HSET", ITEMS_KEY, item.id, JSON.stringify(item));
  },
  async remove(id) {
    return (await redis("HDEL", ITEMS_KEY, id)) > 0;
  },
  /* conta tentativas (para PIN errado); a contagem some sozinha depois de ttl segundos */
  async hit(key, ttl) {
    const count = await redis("INCR", `wishlist:hits:${key}`);
    if (count === 1) await redis("EXPIRE", `wishlist:hits:${key}`, ttl);
    return count;
  },
  async clearHits(key) {
    await redis("DEL", `wishlist:hits:${key}`);
  },
};

/* ---------- arquivo local ---------- */

const DATA_FILE = path.join(__dirname, "data", "wishlist.json");
const hits = new Map();

function readFile() {
  if (!fs.existsSync(DATA_FILE)) return { items: [] };
  return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
}

function writeFile(data) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

const fileStore = {
  kind: "file",
  async list() {
    return readFile().items;
  },
  async get(id) {
    return readFile().items.find((row) => row.id === id) || null;
  },
  async put(item) {
    const data = readFile();
    const index = data.items.findIndex((row) => row.id === item.id);
    if (index === -1) data.items.unshift(item);
    else data.items[index] = item;
    writeFile(data);
  },
  async remove(id) {
    const data = readFile();
    const next = data.items.filter((row) => row.id !== id);
    if (next.length === data.items.length) return false;
    data.items = next;
    writeFile(data);
    return true;
  },
  async hit(key, ttl) {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.until < now) {
      hits.set(key, { count: 1, until: now + ttl * 1000 });
      return 1;
    }
    entry.count += 1;
    return entry.count;
  },
  async clearHits(key) {
    hits.delete(key);
  },
};

if (process.env.VERCEL && !(REDIS_URL && REDIS_TOKEN)) {
  console.error("Falta conectar o Redis (Upstash) ao projeto na Vercel: a lista não vai ser salva.");
}

module.exports = REDIS_URL && REDIS_TOKEN ? redisStore : fileStore;
