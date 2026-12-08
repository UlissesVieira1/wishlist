import { useEffect, useMemo, useRef, useState } from "react";
import { api, getToken, setToken } from "./api";

const CATEGORIES = ["Roupa", "Beleza", "Acessório", "Casa", "Tech", "Livro", "Outro"];
const PRIORITIES = [
  { value: "quero muito", label: "Quero muito", hearts: 3 },
  { value: "gostaria", label: "Gostaria", hearts: 2 },
  { value: "se der", label: "Se der", hearts: 1 },
];

const emptyForm = {
  title: "",
  url: "",
  price: "",
  imageUrl: "",
  images: [],
  brand: "",
  store: "",
  category: "Outro",
  size: "",
  priority: "gostaria",
  notes: "",
};

const SIZES = ["PP", "P", "M", "G", "GG"];
const needsSize = (category) => category === "Roupa";

function priorityOf(value) {
  return PRIORITIES.find((item) => item.value === value) || PRIORITIES[1];
}

/* acha o link mesmo quando vem junto com texto ("Olha isso! https://...") */
function findUrl(value) {
  const match = String(value || "").match(/https?:\/\/[^\s<>"']+/i);
  return match ? match[0].replace(/[).,;!?]+$/, "") : "";
}

function storeFromUrl(url) {
  try {
    const host = new URL(url).hostname.replace(/^(www|m|loja|shop|store)\./, "");
    const name = host.split(".")[0];
    return name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    return "";
  }
}

function priceNumber(price) {
  const digits = String(price || "").replace(/[^\d,.]/g, "");
  if (!digits) return 0;
  const normalized = digits.includes(",")
    ? digits.replace(/\./g, "").replace(",", ".")
    : digits;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : 0;
}

/* máscara de dinheiro: os números entram da direita, como em caixa eletrônico */
function maskPrice(value) {
  const digits = String(value || "").replace(/\D/g, "").replace(/^0+/, "").slice(0, 9);
  if (!digits) return "";
  return (Number(digits) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/* preço que veio da loja: se for em real, passa pela mesma máscara */
function normalizePrice(price) {
  const text = String(price || "").trim();
  if (!text) return "";
  if (!/^(R\$)?[\s \d.,]+$/.test(text)) return text;
  const n = priceNumber(text);
  return n ? n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "";
}

/* foto do celular: diminui para caber na lista sem pesar */
async function shrinkImage(file, max = 900) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function photoCount(item) {
  return new Set([item.imageUrl, ...(item.images || [])].filter(Boolean)).size;
}

function brl(n) {
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
}

function Hearts({ count, size = 12 }) {
  return (
    <span className="hearts" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <svg key={i} width={size} height={size} viewBox="0 0 24 24" className={i < count ? "on" : "off"}>
          <path d="M12 21s-7.5-4.6-9.6-9.3C.9 8.2 3 4.5 6.6 4.5c2.1 0 3.6 1.2 5.4 3.2 1.8-2 3.3-3.2 5.4-3.2 3.6 0 5.7 3.7 4.2 7.2C19.5 16.4 12 21 12 21z" />
        </svg>
      ))}
    </span>
  );
}

function Photo({ src, className, alt = "" }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  if (!src || broken) {
    return (
      <div className={`${className} photo-empty`} aria-hidden="true">
        <svg viewBox="0 0 48 48" width="44" height="44">
          <rect x="8" y="18" width="32" height="22" rx="2" />
          <rect x="6" y="12" width="36" height="7" rx="2" />
          <path d="M24 12v28M24 12c-3-6-10-6-10-2s7 2 10 2c3 0 10 2 10-2s-7-4-10 2" />
        </svg>
      </div>
    );
  }
  return (
    <img
      className={className}
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  );
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" className="icon">
      <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2" />
      <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
    </svg>
  );
}

/* janela de detalhes: galeria com todas as fotos + informações + ações */
function Detail({ item, isEla, onClose, onEdit, onRemove, onReserve }) {
  const dialogRef = useRef(null);
  const stripRef = useRef(null);
  const [index, setIndex] = useState(0);
  const photos = useMemo(
    () => [...new Set([item.imageUrl, ...(item.images || [])].filter(Boolean))],
    [item.imageUrl, item.images]
  );
  const p = priorityOf(item.priority);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  function close() {
    dialogRef.current?.close();
  }

  function go(next) {
    const strip = stripRef.current;
    if (!strip || !photos.length) return;
    const target = (next + photos.length) % photos.length;
    strip.scrollTo({ left: target * strip.clientWidth, behavior: "smooth" });
  }

  return (
    <dialog
      ref={dialogRef}
      className="detail"
      aria-labelledby="detail-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialogRef.current) close(); // clique fora fecha
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") go(index + 1);
        if (event.key === "ArrowLeft") go(index - 1);
      }}
    >
      <div className="detail-body" data-priority={item.priority}>
        <button className="detail-close" type="button" aria-label="Fechar" onClick={close}>
          ×
        </button>

        <div className="detail-gallery">
          <div
            className="strip"
            ref={stripRef}
            onScroll={(event) => {
              const strip = event.currentTarget;
              setIndex(Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth)));
            }}
          >
            {(photos.length ? photos : [""]).map((src, i) => (
              <div className="slide" key={src || "vazio"} aria-hidden={i !== index}>
                <Photo className="slide-photo" src={src} alt={i === 0 ? item.title : ""} />
              </div>
            ))}
          </div>
          {item.reserved ? <span className="stamp">Reservado</span> : null}
          {photos.length > 1 ? (
            <>
              <button className="nav prev" type="button" aria-label="Foto anterior" onClick={() => go(index - 1)}>
                ‹
              </button>
              <button className="nav next" type="button" aria-label="Próxima foto" onClick={() => go(index + 1)}>
                ›
              </button>
              <span className="counter">
                {index + 1} / {photos.length}
              </span>
            </>
          ) : null}
        </div>

        {photos.length > 1 ? (
          <div className="thumbs detail-thumbs" aria-label="Fotos">
            {photos.map((src, i) => (
              <button
                key={src}
                type="button"
                className={`thumb ${i === index ? "on" : ""}`}
                aria-label={`Ver foto ${i + 1}`}
                aria-current={i === index}
                onClick={() => go(i)}
              >
                <img src={src} alt="" referrerPolicy="no-referrer" loading="lazy" />
              </button>
            ))}
          </div>
        ) : null}

        <div className="detail-info">
          <p className="meta">
            <span>{item.category}</span>
            {item.store || item.url ? <span>· {item.store || storeFromUrl(item.url)}</span> : null}
          </p>
          <h2 id="detail-title" className="detail-title">
            {item.title}
          </h2>
          {item.brand ? <p className="brand">{item.brand}</p> : null}
          <div className="detail-row">
            {item.price ? <p className="detail-price">{item.price}</p> : null}
            {item.size ? <span className="size-pill">Tamanho {item.size}</span> : null}
            <span className="wish-pill">
              <Hearts count={p.hearts} size={12} />
              {p.label}
            </span>
          </div>
          {item.notes ? (
            <blockquote className="detail-note">
              <span>{isEla ? "Seu recado" : "Recado dela"}</span>{item.notes}
            </blockquote>
          ) : null}

          <div className="detail-actions">
            {item.url ? (
              <a className="soft" href={item.url} target="_blank" rel="noreferrer">
                Ver na loja ↗
              </a>
            ) : null}
            {isEla ? (
              <>
                <button className="soft" type="button" onClick={() => onEdit(item)}>
                  Editar
                </button>
                <button className="text danger" type="button" onClick={() => onRemove(item)}>
                  Remover
                </button>
              </>
            ) : (
              <button
                className={item.reserved ? "reserved" : "primary"}
                type="button"
                aria-pressed={Boolean(item.reserved)}
                onClick={() => onReserve(item)}
              >
                {item.reserved ? "✓ Reservado — desfazer" : "Vou comprar"}
              </button>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}

export default function App() {
  const [role, setRole] = useState(null);
  const [booting, setBooting] = useState(Boolean(getToken()));
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [items, setItems] = useState([]);
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [filter, setFilter] = useState("Todos");
  const [wish, setWish] = useState(null);
  const [detailId, setDetailId] = useState(null);
  const [toast, setToast] = useState("");
  const lastPull = useRef("");
  const draftRef = useRef(null);
  const fileRef = useRef(null);
  const [photoLinkOpen, setPhotoLinkOpen] = useState(false);
  const toastTimer = useRef(null);

  async function load() {
    setItems(await api.items());
  }

  function notify(message) {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2600);
  }

  useEffect(() => {
    if (!getToken()) return;
    api
      .me()
      .then((me) => {
        setRole(me.role);
        return load();
      })
      .catch(() => {
        setToken(null);
        setRole(null);
      })
      .finally(() => setBooting(false));
  }, []);

  useEffect(() => {
    if ((draft || reading) && draftRef.current) {
      draftRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [editing, reading, Boolean(draft)]);

  async function login(event) {
    event.preventDefault();
    setError("");
    try {
      const session = await api.login(pin);
      setToken(session.token);
      setRole(session.role);
      setPin("");
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  function logout() {
    setToken(null);
    setRole(null);
    setItems([]);
    setDraft(null);
    setLink("");
    setFilter("Todos");
    setWish(null);
    setDetailId(null);
  }

  function openEdit(item) {
    setEditing(item.id);
    setDraft({
      ...emptyForm,
      ...item,
      price: normalizePrice(item.price),
      images: [...new Set([item.imageUrl, ...(item.images || [])].filter(Boolean))],
    });
    setPhotoLinkOpen(false);
    setError("");
    setLink("");
    lastPull.current = "";
  }

  function openBlank() {
    setEditing(null);
    setError("");
    setDraft({ ...emptyForm });
  }

  function closeDraft() {
    setPhotoLinkOpen(false);
    setDraft(null);
    setEditing(null);
    setError("");
    setLink("");
    lastPull.current = "";
  }

  async function pull(raw) {
    const url = findUrl(raw);
    if (!url) {
      if (String(raw || "").trim()) setError("Não achei um link aí. Ele começa com https://");
      return;
    }
    if (url === lastPull.current) return;
    lastPull.current = url;
    setLink(url);
    setPhotoLinkOpen(false);
    setReading(true);
    setDraft(null);
    setError("");
    setEditing(null);
    try {
      const { warning, ...preview } = await api.preview(url);
      if (warning) setError(warning);
      setDraft({
        ...emptyForm,
        ...preview,
        images: preview.images?.length ? preview.images : preview.imageUrl ? [preview.imageUrl] : [],
        url: preview.url || url,
        price: normalizePrice(preview.price),
        category: CATEGORIES.includes(preview.category) ? preview.category : "Outro",
        priority: "gostaria",
        notes: "",
      });
    } catch (err) {
      lastPull.current = "";
      setDraft({ ...emptyForm, url, store: storeFromUrl(url) });
      setError(`${err.message} Preencha abaixo — leva um minuto.`);
    } finally {
      setReading(false);
    }
  }

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) pull(text);
    } catch {
      setError("O navegador não deixou colar. Toque no campo e cole.");
    }
  }

  /* tira da galeria uma foto que não abriu; se era a escolhida, passa para a próxima */
  function dropImage(src) {
    setDraft((d) => {
      if (!d) return d;
      const images = (d.images || []).filter((s) => s !== src);
      const imageUrl = d.imageUrl === src ? images[0] || "" : d.imageUrl;
      return { ...d, images, imageUrl };
    });
  }

  async function takePhotoFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    try {
      const data = await shrinkImage(file);
      setDraft((d) => (d ? { ...d, imageUrl: data, images: [data, ...(d.images || [])] } : d));
      setPhotoLinkOpen(false);
      setError("");
    } catch {
      setError("Não consegui abrir essa foto. Tente outra.");
    }
  }

  /* botão "Colar foto": pega a imagem (ou o endereço dela) que foi copiada na loja */
  async function pastePhoto() {
    try {
      if (navigator.clipboard?.read) {
        const entries = await navigator.clipboard.read();
        for (const entry of entries) {
          const type = entry.types.find((t) => t.startsWith("image/"));
          if (type) {
            const blob = await entry.getType(type);
            await takePhotoFile(new File([blob], "foto", { type }));
            return;
          }
        }
      }
      const text = (await navigator.clipboard?.readText?.()) || "";
      const url = findUrl(text);
      if (url) {
        setDraft((d) => ({ ...d, imageUrl: url, images: [url, ...(d.images || []).filter((s) => s !== url)] }));
        setPhotoLinkOpen(false);
        return;
      }
    } catch {
      /* navegador não deixou ler: mostra o campo para colar na mão */
    }
    setPhotoLinkOpen(true);
  }

  async function saveItem(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const body = {
      title: draft.title,
      url: draft.url,
      price: draft.price,
      notes: draft.notes,
      imageUrl: draft.imageUrl,
      images: [...new Set([draft.imageUrl, ...(draft.images || [])].filter(Boolean))],
      brand: draft.brand,
      store: draft.store || storeFromUrl(draft.url),
      category: draft.category,
      size: needsSize(draft.category) ? draft.size.trim() : "",
      priority: draft.priority,
    };
    try {
      if (editing) await api.update(editing, body);
      else await api.create(body);
      notify(editing ? "Alterado." : "Está na lista.");
      closeDraft();
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeItem(id) {
    if (!confirm("Tirar este presente da lista?")) return false;
    await api.remove(id);
    if (editing === id) closeDraft();
    notify("Removido.");
    await load();
    return true;
  }

  async function toggleReserve(item) {
    setItems((list) => list.map((row) => (row.id === item.id ? { ...row, reserved: !row.reserved } : row)));
    try {
      await api.update(item.id, { reserved: !item.reserved });
      notify(item.reserved ? "Liberado de novo." : "Reservado. Ela não vê isso.");
    } catch (err) {
      setError(err.message);
    }
    await load();
  }

  const isEla = role === "ela";

  const categories = useMemo(() => {
    const used = new Set(items.map((item) => item.category));
    return CATEGORIES.filter((name) => used.has(name));
  }, [items]);

  const shown = useMemo(() => {
    const byWish = wish ? items.filter((item) => (item.priority || "gostaria") === wish) : items;
    if (filter === "Todos") return byWish;
    if (filter === "Livres") return byWish.filter((item) => !item.reserved);
    if (filter === "Reservados") return byWish.filter((item) => item.reserved);
    return byWish.filter((item) => item.category === filter);
  }, [items, filter, wish]);

  const wishCounts = useMemo(() => {
    const counts = {};
    for (const item of items) {
      const key = item.priority || "gostaria";
      counts[key] = (counts[key] || 0) + 1;
    }
    return counts;
  }, [items]);

  const detailItem = detailId ? items.find((item) => item.id === detailId) : null;
  const reservedCount = items.filter((item) => item.reserved).length;
  const total = items.reduce((sum, item) => sum + priceNumber(item.price), 0);

  if (booting) {
    return <div className="gate" aria-busy="true" />;
  }

  if (!role) {
    return (
      <div className="gate">
        <form className="gate-card rise" onSubmit={login}>
          <div className="seal" aria-hidden="true">
            <Hearts count={1} size={22} />
          </div>
          <p className="eyebrow">Aniversário</p>
          <h1>
            Lista<span className="dot">.</span>
          </h1>
          <p className="lede">O PIN dela escreve. O seu só lê.</p>
          <input
            className="pin"
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label="PIN"
            placeholder="• • • •"
            maxLength={8}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
          />
          {error ? <p className="error">{error}</p> : null}
          <button className="primary wide" type="submit" disabled={!pin}>
            Entrar
          </button>
          <p className="hint">No iPhone: Safari → Compartilhar → Adicionar à Tela de Início.</p>
        </form>
      </div>
    );
  }

  const filters = isEla
    ? categories.length > 1
      ? ["Todos", ...categories]
      : []
    : ["Todos", "Livres", "Reservados", ...(categories.length > 1 ? categories : [])];

  return (
    <div className="app">
      <main className="wrap">
        <header className="mast rise">
          <div className="mast-row">
            <div>
              <p className="eyebrow">Aniversário</p>
              <h1>
                Lista<span className="dot">.</span>
              </h1>
            </div>
            <button className="ghost" type="button" onClick={logout}>
              Sair
            </button>
          </div>
          <p className="lede">
            {isEla ? "O que você quer ganhar." : "O que ela quer. Marque o que você vai comprar — ela não vê."}
          </p>
          {items.length ? (
            <dl className="stats">
              <div>
                <dt>Presentes</dt>
                <dd>{items.length}</dd>
              </div>
              {isEla ? null : (
                <div>
                  <dt>Reservados</dt>
                  <dd>{reservedCount}</dd>
                </div>
              )}
              {total ? (
                <div>
                  <dt>Somando</dt>
                  <dd>{brl(total)}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}
        </header>

        {isEla ? (
          <section className="adder rise" style={{ animationDelay: "60ms" }}>
            <form
              className={`linkbar ${reading ? "is-reading" : ""}`}
              onSubmit={(event) => {
                event.preventDefault();
                lastPull.current = "";
                pull(link);
              }}
            >
              <LinkIcon />
              <input
                id="product-link"
                aria-label="Link do produto"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck="false"
                placeholder="Cole o link do produto"
                value={link}
                disabled={reading}
                onChange={(event) => {
                  lastPull.current = "";
                  setLink(event.target.value);
                }}
                onPaste={(event) => {
                  const text = event.clipboardData?.getData("text") || "";
                  if (!findUrl(text)) return;
                  event.preventDefault();
                  pull(text);
                }}
              />
              {link ? (
                <button className="primary slim" type="submit" disabled={reading}>
                  {reading ? "Lendo…" : "Buscar"}
                </button>
              ) : (
                <button className="soft slim" type="button" onClick={pasteFromClipboard}>
                  Colar
                </button>
              )}
              {reading ? <span className="progress" aria-hidden="true" /> : null}
            </form>
            <p className="hint">Cole o link e o nome, o preço e a foto aparecem sozinhos.</p>
            {!draft ? (
              <div className="manual-row">
                <span className="or">ou</span>
                <button className="manual" type="button" onClick={openBlank}>
                  <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
                    <path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" />
                  </svg>
                  Adicionar sem link
                  <small>preencher eu mesma</small>
                </button>
              </div>
            ) : null}
          </section>
        ) : null}

        <div ref={draftRef} className="anchor" />

        {error ? (
          <p className="error banner" role="alert">
            {error}
          </p>
        ) : null}

        {reading ? (
          <div className="draft skeleton" aria-label="Lendo a loja">
            <div className="sk-photo" />
            <div className="sk-lines">
              <span style={{ width: "40%" }} />
              <span style={{ width: "85%", height: "1.6rem" }} />
              <span style={{ width: "30%" }} />
            </div>
          </div>
        ) : null}

        {draft && isEla ? (
          <form
            className="draft pop"
            onSubmit={saveItem}
            onPaste={(event) => {
              // "Copiar imagem" na loja + Ctrl+V em qualquer lugar do formulário
              const file = [...(event.clipboardData?.files || [])].find((f) => f.type.startsWith("image/"));
              if (!file) return;
              event.preventDefault();
              takePhotoFile(file);
            }}
          >
            <div className="draft-media">
              <Photo className="draft-photo" src={draft.imageUrl} />
              {draft.images?.length > 1 ? (
                <>
                  <div className="thumbs" role="radiogroup" aria-label="Escolher a capa">
                    {draft.images.map((src, i) => (
                      <div key={src} className="thumb-wrap">
                        <button
                          type="button"
                          role="radio"
                          aria-checked={draft.imageUrl === src}
                          aria-label={`Foto ${i + 1}${draft.imageUrl === src ? " (capa)" : ""}`}
                          className={`thumb ${draft.imageUrl === src ? "on" : ""}`}
                          onClick={() => setDraft({ ...draft, imageUrl: src })}
                        >
                          <img
                            src={src}
                            alt=""
                            referrerPolicy="no-referrer"
                            onLoad={(event) => {
                              // ícones e miniaturas minúsculas não servem como foto do presente
                              const { naturalWidth: w, naturalHeight: h } = event.currentTarget;
                              if (w < 150 && h < 150) dropImage(src);
                            }}
                            onError={() => dropImage(src)}
                          />
                          {draft.imageUrl === src ? <span className="cover-tag">Capa</span> : null}
                        </button>
                        <button
                          type="button"
                          className="thumb-x"
                          aria-label={`Tirar a foto ${i + 1}`}
                          title="Tirar esta foto"
                          onClick={() => dropImage(src)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                  <p className="field-hint">
                    Toque numa foto para ser a capa. As outras {draft.images.length - 1} aparecem nos detalhes.
                  </p>
                </>
              ) : null}
              <div className="photo-tools">
                <button className="soft slim" type="button" onClick={() => fileRef.current?.click()}>
                  Enviar foto
                </button>
                <button
                  className={`soft slim ${photoLinkOpen ? "on" : ""}`}
                  type="button"
                  aria-expanded={photoLinkOpen}
                  onClick={pastePhoto}
                >
                  Colar foto
                </button>
                {draft.imageUrl ? (
                  <button
                    className="text danger"
                    type="button"
                    onClick={() => setDraft({ ...draft, imageUrl: "", images: [] })}
                  >
                    Sem fotos
                  </button>
                ) : null}
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    takePhotoFile(file);
                  }}
                />
              </div>
              {photoLinkOpen ? (
                <label className="field">
                  <span>Foto copiada da loja</span>
                  <input
                    inputMode="url"
                    autoFocus
                    value={draft.imageUrl.startsWith("data:") ? "" : draft.imageUrl}
                    onChange={(event) => setDraft({ ...draft, imageUrl: event.target.value.trim() })}
                    placeholder="Segure a foto → Copiar o endereço da imagem"
                  />
                  <small className="field-hint">
                    Na loja, clique com o botão direito na foto → <b>Copiar imagem</b> ou{" "}
                    <b>Copiar endereço da imagem</b>. No celular: segure a foto → <b>Copiar</b>.
                  </small>
                </label>
              ) : null}
            </div>

            <div className="draft-fields">
              <p className="eyebrow">
                {editing ? "Editar presente" : draft.title ? "Achei isto — confere?" : "Novo presente"}
                {draft.store ? <span className="store-tag">{draft.store}</span> : null}
              </p>
              <label className="field">
                <span>Nome</span>
                <input
                  required
                  value={draft.title}
                  onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                  placeholder="Ex.: Perfume floral 50 ml"
                />
              </label>
              <div className="pair">
                <label className="field">
                  <span>Preço</span>
                  <input
                    inputMode="decimal"
                    value={draft.price}
                    onChange={(event) => setDraft({ ...draft, price: maskPrice(event.target.value) })}
                    placeholder="R$ 0,00"
                  />
                </label>
                <label className="field">
                  <span>Categoria</span>
                  <select
                    value={draft.category}
                    onChange={(event) => setDraft({ ...draft, category: event.target.value })}
                  >
                    {CATEGORIES.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </label>
              </div>
              {needsSize(draft.category) ? (
                <div className="field size-field">
                  <label htmlFor="size-input">
                    <span>
                      Tamanho <em className="req">obrigatório</em>
                    </span>
                  </label>
                  <div className="size-row">
                    <div className="sizes" role="group" aria-label="Tamanhos comuns">
                      {SIZES.map((size) => (
                        <button
                          key={size}
                          type="button"
                          className={`size ${draft.size === size ? "on" : ""}`}
                          aria-pressed={draft.size === size}
                          onClick={() => setDraft({ ...draft, size })}
                        >
                          {size}
                        </button>
                      ))}
                    </div>
                    <input
                      id="size-input"
                      required
                      value={draft.size}
                      maxLength={20}
                      onChange={(event) => setDraft({ ...draft, size: event.target.value })}
                      onInvalid={(event) => event.currentTarget.setCustomValidity("Escolha o tamanho da roupa.")}
                      onInput={(event) => event.currentTarget.setCustomValidity("")}
                      placeholder="ou 38, 40, Único…"
                    />
                  </div>
                </div>
              ) : null}
              {!draft.url || editing ? (
                <label className="field">
                  <span>Link da loja</span>
                  <input
                    inputMode="url"
                    value={draft.url}
                    onChange={(event) => setDraft({ ...draft, url: event.target.value })}
                    placeholder="https://"
                  />
                </label>
              ) : null}
              <label className="field">
                <span>Recado</span>
                <textarea
                  rows={2}
                  value={draft.notes}
                  onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                  placeholder="Tamanho, cor, o que evitar"
                />
              </label>
              <fieldset className="wishes">
                <legend>Quanto você quer</legend>
                <div className="segmented">
                  {PRIORITIES.map((item) => (
                    <label key={item.value} className={draft.priority === item.value ? "on" : ""}>
                      <input
                        type="radio"
                        name="priority"
                        value={item.value}
                        checked={draft.priority === item.value}
                        onChange={() => setDraft({ ...draft, priority: item.value })}
                      />
                      <Hearts count={item.hearts} size={11} />
                      {item.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="actions">
                <button className="text" type="button" onClick={closeDraft}>
                  Cancelar
                </button>
                <button className="primary" type="submit" disabled={busy}>
                  {busy ? "Guardando…" : editing ? "Salvar" : "Pôr na lista"}
                </button>
              </div>
            </div>
          </form>
        ) : null}

        {items.length ? (
          <nav className="chips wish-chips" aria-label="Filtrar por vontade">
            <button
              type="button"
              className={`chip ${wish === null ? "on" : ""}`}
              aria-pressed={wish === null}
              onClick={() => setWish(null)}
            >
              Todas as vontades
            </button>
            {PRIORITIES.map((item) => (
              <button
                key={item.value}
                type="button"
                className={`chip ${wish === item.value ? "on" : ""}`}
                aria-pressed={wish === item.value}
                disabled={!wishCounts[item.value]}
                onClick={() => setWish(wish === item.value ? null : item.value)}
              >
                <Hearts count={item.hearts} size={11} />
                {item.label}
                <span className="count">{wishCounts[item.value] || 0}</span>
              </button>
            ))}
          </nav>
        ) : null}

        {filters.length ? (
          <nav className={`chips ${items.length ? "chips-tight" : ""}`} aria-label="Filtrar">
            {filters.map((name) => (
              <button
                key={name}
                type="button"
                className={`chip ${filter === name ? "on" : ""}`}
                aria-pressed={filter === name}
                onClick={() => setFilter(name)}
              >
                {name}
              </button>
            ))}
          </nav>
        ) : null}

        {items.length === 0 && !draft && !reading ? (
          <div className="empty rise">
            <Photo className="empty-art" src="" />
            <p>{isEla ? "A lista espera o primeiro link." : "Ela ainda não colocou nenhum presente."}</p>
          </div>
        ) : shown.length === 0 && items.length ? (
          <p className="empty-small">Nada aqui.</p>
        ) : (
          <div className="shelf">
            {shown.map((item, index) => {
              const p = priorityOf(item.priority);
              return (
                <article
                  key={item.id}
                  className={`gift rise ${item.reserved ? "is-reserved" : ""}`}
                  data-priority={item.priority}
                  style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}
                >
                  <div className="gift-media">
                    <Photo className="photo" src={item.imageUrl} />
                    <span className="badge" title={p.label}>
                      <Hearts count={p.hearts} size={11} />
                      {p.label}
                    </span>
                    {item.reserved ? <span className="stamp">Reservado</span> : null}
                    {photoCount(item) > 1 ? (
                      <span className="photo-count" aria-hidden="true">
                        {photoCount(item)} fotos
                      </span>
                    ) : null}
                  </div>
                  <div className="gift-copy">
                    <p className="meta">
                      <span>{item.category}</span>
                      {item.store || item.url ? <span>· {item.store || storeFromUrl(item.url)}</span> : null}
                    </p>
                    <h2 className="name">
                      {/* o cartão inteiro abre os detalhes */}
                      <button className="gift-open" type="button" onClick={() => setDetailId(item.id)}>
                        {item.title}
                      </button>
                    </h2>
                    {item.price || item.size ? (
                      <p className="price">
                        {item.price}
                        {item.size ? <span className="size-tag">Tam. {item.size}</span> : null}
                      </p>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {detailItem ? (
        <Detail
          key={detailItem.id}
          item={detailItem}
          isEla={isEla}
          onClose={() => setDetailId(null)}
          onEdit={(item) => {
            setDetailId(null);
            openEdit(item);
          }}
          onRemove={async (item) => {
            if (await removeItem(item.id)) setDetailId(null);
          }}
          onReserve={toggleReserve}
        />
      ) : null}

      <div className={`toast ${toast ? "show" : ""}`} role="status" aria-live="polite">
        {toast}
      </div>
    </div>
  );
}
