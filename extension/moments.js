// Reads the game's own on-screen messages and tells recorder.js when something worth keeping happened.
// It only watches. Nothing on the page is changed, no key or click is sent, and no player name is read or kept.
globalThis.watchMoments = (tell) => {
  const seen = new WeakSet(), watching = new Map();
  const loaded = (ammo) => {
    const number = parseInt(ammo.querySelector('.in')?.textContent, 10);
    return Number.isFinite(number) ? number : ammo.querySelectorAll('.rounds i:not(.x)').length;
  };
  // The lines in the middle of the screen, such as "Trench complete" or "Town Captured".
  const LINES = [
    [/^town captured/i, 'capture'], [/^revived |^(\d+ )?revives?$/i, 'revive'], [/^healed |^\d* ?heals?\b/i, 'heal'], [/ complete$/i, 'build'], [/^(supply|\d+ crates) delivered/i, 'deliver'],
    [/^(\d+ )?assists?\b/i, 'assist'], [/defused/i, 'defuse'],
  ];
  const line = (p) => {
    if (seen.has(p)) return;
    const text = (p.firstElementChild?.textContent || '').trim();
    if (!text) return; // filled in a moment later
    // "Revived by ..." is the other side of it, that one is seen at #dead.
    if (/^orders? complete/i.test(text) || p.firstElementChild.firstChild.textContent === 'Revived by ') { seen.add(p); return; }
    const hit = LINES.find(([words]) => words.test(text));
    if (hit) { seen.add(p); tell(hit[1]); }
  };
  const on = (el, options, look) => { const o = new MutationObserver((list) => { try { look(list); } catch (e) { console.warn('Whole Hog Recorder: moments', e); } }); o.observe(el, options); return o; };

  const PLACES = {
    '#mid .skulls': (el) => on(el, { childList: true }, (list) => {
      for (const m of list) for (const n of m.addedNodes) if (n.nodeName === 'I') tell(n.classList.contains('head') ? 'headshot' : 'kill');
    }),
    '#mid .lines': (el) => on(el, { childList: true, subtree: true, characterData: true }, () => { for (const p of el.children) line(p); }),
    '#dead': (el) => {
      // Knocked down: shown with the class "down". From there a medic brings the player back, or "down" goes and it is a death.
      const look = () => (el.classList.contains('hide') ? '' : el.classList.contains('down') ? 'down' : 'dead');
      let was = look(), since = performance.now();
      return on(el, { attributes: true, attributeFilter: ['class'] }, () => {
        const now = look();
        if (now === was) return;
        if (!was) { since = performance.now(); tell(now === 'down' ? 'down' : 'death'); }
        if (now) fallen = now === 'dead';
        else if (was === 'down' && !document.querySelector('#hud')?.classList.contains('hide')) tell('revived', (performance.now() - since) / 1000);
        was = now;
      });
    },
    '#hud': (el) => on(el, { attributes: true, attributeFilter: ['class'] }, () => {
      if (fallen && !el.classList.contains('hide')) { fallen = false; tell('respawn'); }
    }),
    '#ammo': (el) => {
      let gun = '', left = loaded(el), shots = [];
      return on(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], characterData: true }, () => {
        const name = el.querySelector('.title')?.textContent || '', now = loaded(el);
        if (name === gun && now < left) {
          const t = performance.now();
          shots = [...shots.filter((x) => t - x < 8000), ...Array(left - now).fill(t)];
          if (shots.length >= 8) { shots = []; tell('shooting'); }
        }
        gun = name; left = now;
      });
    },
  };
  let fallen = false;
  function attach() {
    for (const [place, start] of Object.entries(PLACES)) {
      const el = document.querySelector(place), old = watching.get(place);
      if (el === (old?.el || null)) continue;
      old?.observer.disconnect();
      if (el) watching.set(place, { el, observer: start(el) }); else watching.delete(place);
    }
  }
  setInterval(attach, 2000);
  /** False in menus, on the map before a start and after a death. On the ground, waiting for a medic, still counts as playing. */
  globalThis.isPlaying = () => {
    const hud = document.querySelector('#hud'), dead = document.querySelector('#dead');
    return !hud || !hud.classList.contains('hide') || !!dead && !dead.classList.contains('hide') && dead.classList.contains('down');
  };
  // For the game's developer: window.dispatchEvent(new CustomEvent('wholehog:moment', { detail: 'kill' }))
  addEventListener('wholehog:moment', (e) => { if (typeof e.detail === 'string') tell(e.detail); });
};
