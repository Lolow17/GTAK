// Petits utilitaires d'interface. Tout le texte utilisateur passe par textContent (pas d'injection HTML).
export const $ = (sel, root = document) => root.querySelector(sel);

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const show = (el, on = true) => el.classList.toggle('hidden', !on);

let toastTimer;
export function toast(text, kind = 'info') {
  const el = $('#toast');
  el.textContent = text;
  el.className = `toast ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = 'toast hidden'), 3500);
}

/** Feuille d'actions en bas d'écran. `content` = éléments DOM. */
let sheetOnClose = null;

/** opts.name : identifie la feuille ouverte ; opts.onClose : appelé à la fermeture. */
export function openSheet(title, content, { name = '', onClose = null, compact = false } = {}) {
  const prev = sheetOnClose;
  sheetOnClose = null;
  prev?.();
  const sheet = $('#sheet');
  sheet.dataset.name = name;
  sheetOnClose = onClose;
  sheet.replaceChildren(
    h('div', { class: 'sheet-head' }, h('strong', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Fermer', onclick: closeSheet }, '✕')),
    h('div', { class: 'sheet-body' }, content),
  );
  sheet.classList.toggle('compact', compact);
  show(sheet, true);
  show($('#backdrop'), !compact);
}

export function closeSheet() {
  const cb = sheetOnClose;
  sheetOnClose = null;
  cb?.();
  $('#sheet').dataset.name = '';
  show($('#sheet'), false);
  show($('#backdrop'), false);
}

/** Panneau plein écran (chat, équipe, dossier). */
export function openPanel(title, content, { onClose } = {}) {
  const panel = $('#panel');
  const close = () => {
    show(panel, false);
    panel.dataset.name = '';
    onClose?.();
  };
  panel.replaceChildren(
    h('div', { class: 'panel-head' }, h('button', { class: 'icon-btn', 'aria-label': 'Retour', onclick: close }, '‹'), h('strong', {}, title)),
    h('div', { class: 'panel-body' }, content),
  );
  show(panel, true);
  return close;
}

export const closePanel = () => show($('#panel'), false);

// Bips d'alerte (WebAudio). iOS n'autorise le son qu'après un premier geste de l'utilisateur.
let audioCtx;
export function unlockAudio() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  audioCtx?.resume?.();
}

export function beep({ freq = 880, ms = 180, times = 1, gap = 120 } = {}) {
  if (!audioCtx) return;
  let t = audioCtx.currentTime;
  for (let i = 0; i < times; i++) {
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = 'square';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.25, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + ms / 1000);
    o.connect(g).connect(audioCtx.destination);
    o.start(t);
    o.stop(t + ms / 1000);
    t += (ms + gap) / 1000;
  }
  navigator.vibrate?.(times > 1 ? [200, 100, 200] : 150);
}
