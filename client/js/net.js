// Connexion temps réel au serveur GTAK, avec reconnexion automatique.
export class Connection extends EventTarget {
  constructor() {
    super();
    this.ws = null;
    this.wanted = false;
    this.retry = 0;
    this.missionId = null;
    this.queue = [];
  }

  get online() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect() {
    this.wanted = true;
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.emit('status', { online: true });
      if (this.missionId) this.send({ t: 'join', missionId: this.missionId });
      const q = this.queue.splice(0);
      q.forEach((m) => this.send(m));
    };
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      this.emit(m.t, m);
    };
    ws.onclose = (e) => {
      this.emit('status', { online: false, code: e.code });
      if (!this.wanted) return;
      const delay = Math.min(15000, 500 * 2 ** this.retry++);
      setTimeout(() => this.wanted && this.connect(), delay);
    };
  }

  disconnect() {
    this.wanted = false;
    this.missionId = null;
    this.ws?.close();
  }

  join(missionId) {
    this.missionId = missionId;
    this.send({ t: 'join', missionId });
  }

  leave() {
    this.missionId = null;
    this.send({ t: 'leave' });
  }

  /** Envoie un message ; les actions importantes sont mises en file si la connexion est coupée. */
  send(msg, { queue = false } = {}) {
    if (this.online) this.ws.send(JSON.stringify(msg));
    else if (queue) this.queue.push(msg);
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  on(type, fn) {
    this.addEventListener(type, (e) => fn(e.detail));
  }
}
