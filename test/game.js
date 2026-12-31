// Stand-in for the game: WebGPU canvas under an HTML overlay, sound through one AudioContext.
// Once a second the picture turns white and a tone sounds at the same moment, so the sync can be measured.
const c = document.createElement('canvas'); c.width = 1280; c.height = 720; document.querySelector('#app').append(c);
let ac = null, flash = -1; window.kind = 'none';
window.startSound = () => {
  ac = new AudioContext(); const master = ac.createGain(); master.connect(ac.destination);
  setInterval(() => { const o = ac.createOscillator(); o.frequency.value = 1000; o.connect(master); o.start(); o.stop(ac.currentTime + 0.1); flash = performance.now(); }, 1000);
};
const color = (t) => (t - flash < 100 ? [1, 1, 1] : [0.1, 0.25 + 0.2 * Math.sin(t / 500), 0.1]);
const adapter = location.search !== '?gl' && await navigator.gpu?.requestAdapter();
if (adapter) {
  window.kind = 'webgpu';
  const device = await adapter.requestDevice(), g = c.getContext('webgpu');
  g.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
  const draw = (t) => { const e = device.createCommandEncoder(), [r, gr, b] = color(performance.now());
    e.beginRenderPass({ colorAttachments: [{ view: g.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r, g: gr, b, a: 1 } }] }).end();
    device.queue.submit([e.finish()]); requestAnimationFrame(draw); };
  draw();
} else {
  window.kind = 'webgl'; const g = c.getContext('webgl2');
  const draw = () => { g.clearColor(...color(performance.now()), 1); g.clear(g.COLOR_BUFFER_BIT); requestAnimationFrame(draw); }; draw();
}
window.speak = () => { const d = new AudioDecoder({ output: (x) => x.close(), error: () => {} }); d.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
  try { d.decode(new EncodedAudioChunk({ type: 'key', timestamp: 0, data: new Uint8Array([0xf8, 0xff, 0xfe]) })); } catch (e) { console.log(e.message); } };

// The same nodes and words the game uses for its messages
const $ = (q) => document.querySelector(q);
window.pressed = 0; $('#menu').onclick = () => { window.pressed++; };
window.kill = (head) => { const i = document.createElement('i'); if (head) i.className = 'head'; $('#mid .skulls').append(i); };
window.line = (text) => { const p = document.createElement('p'); p.innerHTML = '<span></span><i>+10</i>'; $('#mid .lines').append(p); p.firstElementChild.textContent = text; setTimeout(() => p.remove(), 3000); };
window.shoot = () => $('#ammo .rounds i:not(.x)').classList.add('x');
window.revived = (html) => { const p = document.createElement('p'); p.innerHTML = '<span></span><i></i>'; $('#mid .lines').append(p); p.firstElementChild.innerHTML = html; setTimeout(() => p.remove(), 3000); };
window.reload = () => document.querySelectorAll('#ammo .rounds i').forEach((i) => i.classList.remove('x'));
window.down = () => { $('#dead').classList.add('hide'); $('#hud').classList.add('hide'); requestAnimationFrame(() => { $('#dead').classList.add('down'); $('#dead').classList.remove('hide'); }); };
window.lost = () => $('#dead').classList.remove('down');
window.leave = () => { $('#dead').classList.add('hide'); $('#hud').classList.add('hide'); };
window.die = () => { $('#dead').classList.remove('hide'); $('#hud').classList.add('hide'); };
window.born = () => { $('#dead').classList.add('hide'); $('#hud').classList.remove('hide'); };
