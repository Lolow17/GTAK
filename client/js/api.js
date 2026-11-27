// Appels à l'API REST du serveur GTAK (le jeton est dans un cookie HttpOnly).
async function call(method, url, body, headers = {}) {
  const opts = { method, headers: { ...headers }, credentials: 'same-origin' };
  if (body instanceof Blob || body instanceof ArrayBuffer) opts.body = body;
  else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(url, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(data.error || `Erreur ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return data;
}

export const api = {
  me: () => call('GET', '/api/me'),
  login: (callsign, code) => call('POST', '/api/login', { callsign, code }),
  logout: () => call('POST', '/api/logout'),
  missions: () => call('GET', '/api/missions'),
  createMission: (name) => call('POST', '/api/missions', { name }),
  mission: (id) => call('GET', `/api/missions/${id}`),
  updateMission: (id, patch) => call('PATCH', `/api/missions/${id}`, patch),
  upload: (id, file) => call('POST', `/api/missions/${id}/files?name=${encodeURIComponent(file.name)}`, file, { 'Content-Type': file.type }),
  fileUrl: (id) => `/api/files/${id}`,
};
