const dns = require("dns").promises;

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function fail(message, status = 422) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/* ---------- segurança: só sites públicos ---------- */

function isPrivateAddress(ip) {
  const value = String(ip).toLowerCase();
  if (value.includes(":")) {
    if (value.startsWith("::ffff:")) return isPrivateAddress(value.slice(7));
    return (
      value === "::" ||
      value === "::1" ||
      value.startsWith("fe80:") ||
      value.startsWith("fc") ||
      value.startsWith("fd")
    );
  }
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

async function assertPublicHttpUrl(raw) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw fail("Esse link não abre.", 400);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw fail("Use um link que comece com https://", 400);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw fail("Esse link não pode ser lido daqui.", 400);
  }
  let records;
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw fail("Não encontrei esse site.", 400);
  }
  if (!records.length || records.some((record) => isPrivateAddress(record.address))) {
    throw fail("Esse link não pode ser lido daqui.", 400);
  }
  return url;
}

/* ---------- download ---------- */

function decodeBody(bytes, contentType) {
  let charset = (contentType.match(/charset=([\w-]+)/i) || [])[1];
  if (!charset) {
    const head = bytes.subarray(0, 4096).toString("latin1");
    charset =
      (head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] ||
      (head.match(/<\?xml[^>]+encoding=["']([\w-]+)/i) || [])[1];
  }
  try {
    return new TextDecoder(charset || "utf-8").decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

async function fetchPage(raw, userAgent, accept = "text/html,application/xhtml+xml") {
  let current = await assertPublicHttpUrl(raw);
  for (let hop = 0; hop < 6; hop += 1) {
    const response = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
      headers: {
        Accept: accept,
        "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.6",
        "Cache-Control": "no-cache",
        "User-Agent": userAgent,
      },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw fail("A loja redirecionou sem destino.");
      current = await assertPublicHttpUrl(new URL(location, current).href);
      continue;
    }
    if (!response.ok) {
      const error = fail("A loja não deixou abrir essa página.");
      error.httpStatus = response.status;
      throw error;
    }
    const type = response.headers.get("content-type") || "";
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 4_000_000) throw fail("A página é grande demais para ler.");
    return { body: decodeBody(bytes, type), type, pageUrl: current };
  }
  throw fail("A loja redirecionou demais.");
}

/* ---------- utilidades de texto ---------- */

const NAMED_ENTITIES = {
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
  ccedil: "ç",
  atilde: "ã",
  otilde: "õ",
  aacute: "á",
  eacute: "é",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  acirc: "â",
  ecirc: "ê",
  ocirc: "ô",
  agrave: "à",
  reg: "®",
  trade: "™",
  copy: "©",
};

function decodeHtml(value) {
  return String(value || "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (all, name) => {
      const hit = NAMED_ENTITIES[name.toLowerCase()];
      if (!hit) return all;
      return name[0] === name[0].toUpperCase() && name.length > 2 ? hit.toUpperCase() : hit;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(value) {
  return decodeHtml(String(value || "").replace(/<[^>]+>/g, " "));
}

function readMetaAll(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const out = [];
  const tagRe = /<meta\b[^>]*>/gi;
  const keyRe = new RegExp(`(?:property|name|itemprop)\\s*=\\s*["']${escaped}["']`, "i");
  let match;
  while ((match = tagRe.exec(html))) {
    const tag = match[0];
    if (!keyRe.test(tag)) continue;
    const content = tag.match(/content\s*=\s*"([^"]*)"/i) || tag.match(/content\s*=\s*'([^']*)'/i);
    if (content && content[1].trim()) out.push(decodeHtml(content[1]));
  }
  return out;
}

function readMeta(html, ...keys) {
  for (const key of keys) {
    const hit = readMetaAll(html, key)[0];
    if (hit) return hit;
  }
  return "";
}

function absoluteUrl(href, base) {
  if (!href) return "";
  try {
    const url = new URL(String(href).trim().replace(/^\/\//, "https://"), base);
    if (url.protocol === "http:") url.protocol = "https:";
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

/* ---------- JSON-LD ---------- */

function flattenNodes(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    node.forEach((item) => flattenNodes(item, out));
    return out;
  }
  out.push(node);
  if (node["@graph"]) flattenNodes(node["@graph"], out);
  if (node.mainEntity) flattenNodes(node.mainEntity, out);
  if (node.itemListElement) flattenNodes(node.itemListElement, out);
  return out;
}

function readJsonLd(html) {
  const blocks = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html))) {
    const raw = match[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, "");
    try {
      blocks.push(JSON.parse(raw));
    } catch {
      try {
        // algumas lojas deixam quebras de linha cruas dentro das strings
        blocks.push(JSON.parse(raw.replace(/[\r\n\t]+/g, " ")));
      } catch {
        /* JSON quebrado: ignora */
      }
    }
  }
  return blocks.flatMap((block) => flattenNodes(block));
}

function hasType(node, name) {
  const type = node["@type"];
  const types = Array.isArray(type) ? type : [type];
  return types.some((item) => String(item || "").toLowerCase() === name);
}

function asText(value) {
  if (!value) return "";
  if (typeof value === "string" || typeof value === "number") return decodeHtml(String(value));
  if (Array.isArray(value)) return asText(value[0]);
  if (typeof value === "object") return asText(value.name || value["@id"] || "");
  return "";
}

function imageList(value, base) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list
    .map((raw) => (typeof raw === "object" && raw ? raw.url || raw.contentUrl || raw["@id"] : raw))
    .map((href) => absoluteUrl(href, base))
    .filter(Boolean);
}

function offerPrice(offers) {
  const list = Array.isArray(offers) ? offers : offers ? [offers] : [];
  for (const offer of list) {
    if (!offer || typeof offer !== "object") continue;
    const spec = Array.isArray(offer.priceSpecification)
      ? offer.priceSpecification[0]
      : offer.priceSpecification;
    const amount = offer.price ?? offer.lowPrice ?? spec?.price ?? offer.highPrice;
    if (amount != null && amount !== "" && Number(String(amount).replace(",", ".")) !== 0) {
      return { amount, currency: offer.priceCurrency || spec?.priceCurrency || "" };
    }
    if (offer.offers) {
      const nested = offerPrice(offer.offers);
      if (nested.amount) return nested;
    }
  }
  return { amount: "", currency: "" };
}

/* ---------- preço ---------- */

function toNumber(raw) {
  let text = String(raw).replace(/[^\d.,]/g, "");
  if (!text) return NaN;
  const lastComma = text.lastIndexOf(",");
  const lastDot = text.lastIndexOf(".");
  if (lastComma > lastDot) {
    text = text.replace(/\./g, "").replace(",", ".");
  } else if (lastDot > lastComma && lastComma !== -1) {
    text = text.replace(/,/g, "");
  } else if (lastDot !== -1 && /^\d{1,3}(\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, "");
  }
  return Number(text);
}

function formatPrice(amount, currency, brazilian) {
  if (amount == null || amount === "") return "";
  const number = typeof amount === "number" ? amount : toNumber(amount);
  if (!Number.isFinite(number) || number <= 0) return "";
  let code = String(currency || "").toUpperCase();
  if (code === "R$") code = "BRL";
  if (!code && brazilian) code = "BRL";
  if (!/^[A-Z]{3}$/.test(code)) return number.toLocaleString("pt-BR", { minimumFractionDigits: 2 });
  try {
    return number.toLocaleString("pt-BR", { style: "currency", currency: code });
  } catch {
    return `${code} ${number.toFixed(2)}`;
  }
}

function priceFromText(html) {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(s|del|strike)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;| /g, " ");
  const re = /(\d+\s*x\s*(?:de\s*)?)?R\$\s*([\d.]+,\d{2})/gi;
  let match;
  const found = [];
  while ((match = re.exec(text))) {
    if (match[1]) continue; // parcela "10x de R$ 19,90"
    const before = text.slice(Math.max(0, match.index - 12), match.index).toLowerCase();
    if (/\bde\s*$/.test(before) && !/\bpor\s*$/.test(before)) continue; // "de R$ 299 por..."
    found.push(match[2]);
    if (found.length > 3) break;
  }
  return found[0] || "";
}

/* ---------- categoria / título ---------- */

function guessCategory(blob) {
  const text = blob.toLowerCase();
  if (/perfum|body splash|body mist|hair mist|fragr[aâ]ncia|desodorante|[oó]leo corporal|protetor solar|beleza|cosm|sabonete|hidrat|col[oô]nia|maquiag|batom|base l[ií]quida|r[ií]mel|shampoo|condicionador|cabelo|skin ?care|s[eé]rum|creme|esmalte|eau de/.test(text)) {
    return "Beleza";
  }
  if (/t[eê]nis|sand[aá]lia|sapato|bota|chinelo|rasteira|scarpin|mule\b/.test(text)) return "Roupa";
  if (/vestido|roupa|camis|cal[cç]a|saia|biqu|mai[oô]|moda|blusa|macac[aã]o|cropped|jaqueta|casaco|short|pijama|lingerie|suti[aã]|top\b/.test(text)) {
    return "Roupa";
  }
  if (/bolsa|colar|brinco|anel|pulseira|rel[oó]gio|[oó]culos|joia|bijou|carteira/.test(text)) return "Acessório";
  if (/vela|difusor|ambiente|decora|aroma|casa\b|cozinha|panela|caneca|almofada|len[cç]ol|toalha|lumin[aá]ria/.test(text)) {
    return "Casa";
  }
  if (/livro|romance|edi[cç][aã]o|capa (dura|comum)|kindle/.test(text)) return "Livro";
  if (/fone|eletr[oô]nic|celular|smartphone|notebook|tablet|ipad|iphone|airpods|c[aâ]mera|smartwatch|caixa de som|bluetooth/.test(text)) {
    return "Tech";
  }
  return "Outro";
}

const KNOWN_STORES = {
  mercadolivre: "Mercado Livre",
  magazineluiza: "Magalu",
  farmrio: "Farm Rio",
  netshoes: "Netshoes",
  boticario: "O Boticário",
  shein: "Shein",
  zara: "Zara",
  renner: "Renner",
  amazon: "Amazon",
  shopee: "Shopee",
  sephora: "Sephora",
};

function storeName(hostname) {
  const parts = hostname.replace(/^((www|m|loja|shop|store|produto|lista|br)\.)+/, "").split(".");
  const name = parts[0] || hostname;
  return KNOWN_STORES[name.toLowerCase()] || name.charAt(0).toUpperCase() + name.slice(1);
}

function cleanTitle(title, hostname) {
  const brand = hostname.replace(/^(www|m|loja|shop|store)\./, "").split(".")[0];
  return decodeHtml(title)
    .replace(
      new RegExp(`\\s*[|\\-–—:]\\s*[^|\\-–—:]*(${brand}|loja oficial|site oficial|compre (j[aá]|online))[^|\\-–—:]*$`, "i"),
      ""
    )
    .replace(/\s*\|\s*[^|]{1,40}$/, (tail) => (/\d/.test(tail) ? tail : ""))
    .replace(/^compre\s+/i, "")
    // código interno grudado com _ no fim ("..._farm Mara_amarelo")
    .replace(/^((?:[^\s_]+\s+){2,}[^\s_]+)_\S.*$/, "$1")
    // trecho repetido em seguida ("Hawaii Do Zeca Hawaii Do Zeca")
    .replace(/\b(\S+(?:\s+\S+){1,6})\s+\1\b/gi, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/* ---------- lojas específicas ---------- */

function amazonExtras(html, base) {
  const title = stripTags((html.match(/id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1]);
  const images = [];
  const hiRes = html.matchAll(/"hiRes"\s*:\s*"([^"]+)"/g);
  for (const m of hiRes) images.push(absoluteUrl(m[1], base));
  const old = html.match(/data-old-hires=["']([^"']+)["']/i);
  if (old) images.unshift(absoluteUrl(old[1], base));
  const dyn = html.match(/data-a-dynamic-image=["']\{&quot;([^&]+)&quot;/i);
  if (dyn) images.push(absoluteUrl(decodeHtml(dyn[1]), base));
  let price = "";
  const core = html.match(/id=["'](?:corePrice[^"']*|apex_desktop|corePriceDisplay[^"']*)["'][\s\S]{0,4000}?class=["']a-offscreen["'][^>]*>([^<]+)</i);
  if (core) price = decodeHtml(core[1]);
  if (!price) {
    const whole = html.match(/class=["']a-price-whole["'][^>]*>([\d.]+)/i);
    const frac = html.match(/class=["']a-price-fraction["'][^>]*>(\d+)/i);
    if (whole) price = `${whole[1]},${frac ? frac[1] : "00"}`;
  }
  return { title, images: images.filter(Boolean), price };
}

async function shopifyProduct(pageUrl) {
  const match = pageUrl.pathname.match(/\/products\/([^/?#]+)/);
  if (!match) return null;
  const jsonUrl = new URL(`${pageUrl.pathname.slice(0, match.index)}/products/${match[1]}.js`, pageUrl);
  try {
    const { body } = await fetchPage(jsonUrl.href, DESKTOP_UA, "application/json");
    const data = JSON.parse(body);
    const variantId = pageUrl.searchParams.get("variant");
    const variant = (data.variants || []).find((v) => String(v.id) === variantId);
    const cents = variant?.price ?? data.price;
    return {
      title: data.title,
      brand: data.vendor,
      amount: cents != null ? Number(cents) / 100 : "",
      images: (data.images || []).map((src) => absoluteUrl(src, pageUrl)).filter(Boolean),
      type: data.product_type || "",
      description: stripTags(data.description || ""),
    };
  } catch {
    return null;
  }
}

/* ---------- galeria: fotos da página que são deste produto ---------- */

function slugTokens(pageUrl) {
  const words = decodeURIComponent(pageUrl.pathname)
    .toLowerCase()
    .split(/[^a-z0-9à-ú]+/)
    .filter(Boolean);
  const numbers = words.filter((w) => /^\d{5,}$/.test(w));
  const STOP = new Set(["produto", "products", "product", "html", "feminino", "masculino", "branco", "preto", "white", "black"]);
  const names = words.filter((w) => /^[a-zà-ú]{4,}$/.test(w) && !STOP.has(w));
  return { numbers, names };
}

function belongsToProduct(src, tokens) {
  const file = decodeURIComponent(src).toLowerCase();
  if (tokens.numbers.some((n) => file.includes(n))) return true;
  const hits = tokens.names.filter((w) => file.includes(w)).length;
  return hits >= 2;
}

function galleryImages(html, pageUrl) {
  const tokens = slugTokens(pageUrl);
  if (!tokens.numbers.length && tokens.names.length < 2) return [];
  const found = [];
  const seen = new Set();
  const text = html.replace(/&quot;|&#34;/g, '"').replace(/&amp;/g, "&").replace(/\\u002F/gi, "/");
  const re = /(?:https?:)?\/\/[^"'\s\\<>()&]+?\.(?:jpe?g|png|webp|avif)(?:\?[^"'\s\\<>()]*)?/gi;
  let match;
  while ((match = re.exec(text)) && found.length < 12) {
    let src = match[0];
    if (!belongsToProduct(src, tokens)) continue;
    // a mesma foto vem em vários tamanhos: fica uma por arquivo
    const file = src.replace(/[?#].*$/, "").split("/").pop().replace(/[-_]\d{2,4}x\d{2,4}(?=\.)/, "");
    if (seen.has(file)) continue;
    seen.add(file);
    // VTEX: pede um tamanho bom (ids/123-800-1200)
    src = src.replace(/(\/arquivos\/ids\/\d+)(?:-\d+-\d+)?\//, "$1-800-1200/");
    found.push(src);
  }
  return found;
}

/* ---------- extração principal ---------- */

function extractFromHtml(html, pageUrl) {
  const host = pageUrl.hostname;
  const brazilian = host.endsWith(".br") || /lang=["']pt/i.test(html.slice(0, 2000));
  const nodes = readJsonLd(html);
  const product =
    nodes.find((node) => hasType(node, "product")) ||
    nodes.find((node) => hasType(node, "productgroup")) ||
    nodes.find((node) => node.offers && node.name);
  const variant = product?.hasVariant ? [].concat(product.hasVariant)[0] : null;

  let title = "";
  let brand = "";
  let images = [];
  let amount = "";
  let currency = "";
  let description = "";
  let rawCategory = "";

  if (product) {
    title = asText(product.name);
    brand = asText(product.brand || product.manufacturer);
    images = imageList(product.image || variant?.image, pageUrl);
    const offer = offerPrice(product.offers || variant?.offers);
    amount = offer.amount;
    currency = offer.currency;
    description = stripTags(asText(product.description));
    rawCategory = asText(product.category);
  }

  if (/amazon\./.test(host)) {
    const extra = amazonExtras(html, pageUrl);
    title = title || extra.title;
    images = [...extra.images, ...images];
    if (!amount && extra.price) {
      amount = extra.price;
      currency = currency || (brazilian ? "BRL" : "");
    }
  }

  if (!title) {
    title =
      readMeta(html, "og:title", "twitter:title", "name") ||
      decodeHtml((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1]?.replace(/<[^>]+>/g, " ")) ||
      decodeHtml((html.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1]);
  }

  // antes das imagens de compartilhamento, que às vezes são só a logo da loja
  images.push(...galleryImages(html, pageUrl));

  images.push(
    ...readMetaAll(html, "og:image:secure_url"),
    ...readMetaAll(html, "og:image"),
    ...readMetaAll(html, "twitter:image"),
    ...readMetaAll(html, "image")
  );
  const imageSrc = html.match(/<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i);
  if (imageSrc) images.push(imageSrc[1]);

  if (!amount) {
    amount = readMeta(
      html,
      "product:price:amount",
      "og:price:amount",
      "product:sale_price:amount",
      "price"
    );
    currency =
      currency ||
      readMeta(html, "product:price:currency", "og:price:currency", "priceCurrency");
  }
  if (!amount) {
    const attr = html.match(/itemprop=["']price["'][^>]*content=["']([\d.,]+)["']/i) ||
      html.match(/content=["']([\d.,]+)["'][^>]*itemprop=["']price["']/i);
    if (attr) amount = attr[1];
  }
  if (!amount && brazilian) {
    amount = priceFromText(html);
    if (amount) currency = "BRL";
  }

  if (!brand) brand = readMeta(html, "product:brand", "og:brand", "brand");
  if (!description) description = readMeta(html, "og:description", "description", "twitter:description");

  return {
    title,
    brand,
    images,
    amount,
    currency,
    description,
    rawCategory,
    brazilian,
  };
}

/* troca miniaturas pequenas pela versão grande, quando a loja deixa escolher pelo endereço */
function biggerImage(href) {
  return (
    href
      // Mercado Livre: ...-I.jpg / -V.webp (pequenas) → -O (original)
      .replace(/(mlstatic\.com\/D_)Q_(NP_)/i, "$1NQ_$2")
      .replace(/(mlstatic\.com\/[^?]+-)[A-NP-Z](\.(?:jpe?g|webp|png))/i, "$1O$2")
      // Shopify: foto_100x100.jpg → foto.jpg
      .replace(/(cdn\.shopify\.com\/[^?]+?)_(?:\d+x\d*|\d*x\d+|small|thumb|compact|medium)(@2x)?(\.(?:jpe?g|png|webp))/i, "$1$3")
  );
}

function finish(found, pageUrl) {
  const seen = new Set();
  const images = [];
  for (const raw of found.images) {
    const href = biggerImage(absoluteUrl(raw, pageUrl));
    if (!href || /\.svg(\?|$)|logo|sprite|placeholder|blank\.gif|favicon|icon[-_]/i.test(href)) continue;
    const key = href.replace(/[?#].*$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    images.push(href);
    if (images.length >= 8) break;
  }
  const title = cleanTitle(found.title || "", pageUrl.hostname);
  const brand = found.brand && found.brand.toLowerCase() !== title.toLowerCase() ? found.brand : "";
  return {
    title,
    brand: brand.slice(0, 60),
    price: formatPrice(found.amount, found.currency, found.brazilian),
    imageUrl: images[0] || "",
    images,
    category: guessCategory(`${found.rawCategory} ${title} ${found.description || ""}`.slice(0, 600)),
    store: storeName(pageUrl.hostname),
    url: pageUrl.href,
  };
}

function looksBlocked(result) {
  const title = result.title.toLowerCase().trim();
  const store = result.store.toLowerCase();
  return (
    !title ||
    title === store ||
    /^(www.)?[a-z0-9-]+.(com|net|com.br|br)$/.test(title) ||
    /captcha|robot|rob[oô]|access denied|acesso negado|just a moment|attention required|verifica|page not found|p[aá]gina n[aã]o encontrada|404/.test(title)
  );
}

function isUseful(result) {
  return !looksBlocked(result) && Boolean(result.price || result.imageUrl);
}

async function scrapeProduct(raw) {
  let best = null;
  let lastError = null;

  for (const ua of [MOBILE_UA, DESKTOP_UA]) {
    try {
      const { body, type, pageUrl } = await fetchPage(raw, ua);
      if (!/html|xml|text\/plain/i.test(type) && type) {
        throw fail("Esse link não é uma página de produto.");
      }
      const found = extractFromHtml(body, pageUrl);

      if (/cdn\.shopify\.com|Shopify\.shop/.test(body)) {
        const shop = await shopifyProduct(pageUrl);
        if (shop) {
          found.title = found.title || shop.title;
          found.brand = found.brand || shop.brand;
          if (!found.amount && shop.amount) found.amount = shop.amount;
          found.images = [...shop.images, ...found.images];
          found.rawCategory = `${found.rawCategory} ${shop.type}`;
        }
      }

      const result = finish(found, pageUrl);
      if (looksBlocked(result)) continue;
      if (!best || score(result) > score(best)) best = result;
      if (result.title && result.price && result.imageUrl) break;
    } catch (err) {
      lastError = err;
      if (err.httpStatus === 404 || err.status === 400) break;
    }
  }

  if (best && (isUseful(best) || best.title)) return best;
  if (lastError && lastError.status === 400) throw lastError;
  const guess = guessFromUrl(raw);
  if (guess) return guess;
  throw fail("Essa loja não deixa ler a página automaticamente.");
}

/* ---------- quando a loja bloqueia: o que dá para tirar do próprio link ---------- */

const SLUG_JUNK = /^(p|dp|gp|product|produto|products|item|itm|ip|buy|br|pt|pt-br|-)$/i;

function titleFromSlug(segment) {
  let text = decodeURIComponent(segment)
    .replace(/\.(html?|aspx|php)$/i, "")
    .replace(/-i\.\d+\.\d+$/i, "") // Shopee: nome-i.loja.item
    .replace(/^MLB-?\d+-?/i, "") // Mercado Livre: MLB-123-nome
    .replace(/[-_](JM|MLB\d+)$/i, "")
    .replace(/([-_]\d{4,}){1,3}$/, "") // códigos no fim: -376331-07448
    .replace(/[-_+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!/[a-zà-ú]{3,}.*\s.*[a-zà-ú]{2,}/i.test(text)) return "";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function guessFromUrl(raw) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    return null;
  }
  const segments = url.pathname.split("/").filter((s) => s && !SLUG_JUNK.test(s));
  let title = "";
  for (const segment of segments.sort((a, b) => b.length - a.length)) {
    title = titleFromSlug(segment);
    if (title) break;
  }
  const images = [];
  // Shopee põe o código da foto no link
  if (/shopee\./i.test(url.hostname)) {
    for (const id of (url.searchParams.get("image_ids") || "").split(",").filter(Boolean)) {
      if (/^[\w-]+$/.test(id)) images.push(`https://down-br.img.susercontent.com/file/${id}`);
    }
  }
  if (!title && !images.length) return null;
  return {
    title,
    brand: "",
    price: "",
    imageUrl: images[0] || "",
    images,
    category: guessCategory(title),
    store: storeName(url.hostname),
    url: url.href,
    warning: "A loja não deixou ler a página, então peguei o que dava do próprio link. Confira o preço e a foto.",
  };
}

function score(result) {
  return (result.title ? 2 : 0) + (result.price ? 2 : 0) + (result.imageUrl ? 1 : 0) + result.images.length * 0.01;
}

module.exports = { scrapeProduct, guessFromUrl, cleanTitle, extractFromHtml, finish, toNumber, formatPrice };
