const TOKEN_KEY = "wishlist-token";

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function request(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body && !(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || "Algo deu errado.");
    error.status = res.status;
    throw error;
  }
  return data;
}

export const api = {
  login: (pin) => request("/api/login", { method: "POST", body: JSON.stringify({ pin }) }),
  me: () => request("/api/me"),
  items: () => request("/api/items"),
  preview: (url) => request("/api/preview", { method: "POST", body: JSON.stringify({ url }) }),
  create: (item) => request("/api/items", { method: "POST", body: JSON.stringify(item) }),
  update: (id, item) => request(`/api/items/${id}`, { method: "PATCH", body: JSON.stringify(item) }),
  remove: (id) => request(`/api/items/${id}`, { method: "DELETE" }),
};
