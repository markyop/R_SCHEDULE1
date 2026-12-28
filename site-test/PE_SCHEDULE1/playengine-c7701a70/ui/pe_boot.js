// PlayEngine title screen and start sequence ("Cinema"), shared by every console port. Load pe_boot.css with it.
//
// The page keeps its own markup for what only it knows (options, the Play button, the loading line) and its own focus
// and translations; PEBoot dresses that markup and builds the rest:
//
//   PEBoot.title({ root, panel, chip: 'PS2', lang, art: 'img/pic1.png', icon: 'img/icon0.png', iconShape: 'wide' | 'square' })
//     The IGDB banner and cover from pe-art.json (tools/game_art.py) win over art and icon; the cover is portrait.
//     root gets the key art, shade, grain and the PlayEngine brand; inside panel the .eyebrow gets the console chip, the
//     h1 gets the game icon next to it and a "Rendered with WebGPU" line under it. Mark the loading block .pe-load (its
//     first <p> is the status line), the options block .pe-opts and the Play button .pe-play.
//     benchAfter (optional promise): the device check (no kept result) waits for it, 20 s at most, e.g. the engine's
//     wasm compile, which would take the cores the CPU test measures.
//   PEBoot.loadProgress(fraction | null)      percentage next to the status line
//   PEBoot.failed()                           the Play button drops its spinner
//   PEBoot.leaveTitle() -> Promise            fades the title screen out; resolves once it is invisible
//   PEBoot.setApi('webgpu' | 'webgl2')        once PlayEngine reports its backend
//   PEBoot.setLang(lang)                      when the page language changes
//   PEBoot.device() -> Promise                the device check's verdict for this console (see quality below), or null
//   PEBoot.boot({ game, title, steps: [{ tx, detailTx, bar }], note, translate }) -> controller
//     title, note and each step's tx/detailTx are the page's own translation keys: they are written as data-tx so the
//     page's language switch redraws them. The controller has set(i, 'active' | 'done'), detail(i) and bar(i) (elements
//     the page writes into), progress(fraction) and leave() -> Promise.
//   PEBoot.menu({ root, stage, chip: 'PS2', game, info, focus }) -> controller
//     The in-game menu ("Vignette"): the paused game shrinks into a card on the left, over the key art blurred, and the
//     menu fills the right in sections. root is the page's menu layer; it holds .pe-menu-body, whose children are
//     <section class="pe-sec" data-tab="game | display | controls | saves | together"> with the page's own rows. stage
//     is the element that holds the game canvas: it is moved and scaled into the card with a CSS transform, so the last
//     frame shows without reading it back. info (optional) is the page's own info line, moved under the card. focus is
//     the page's "focus the first row" function, called after each change of section. The controller has open()
//     (before the page shows root), close(), tab(step) -> true if the section changed (LB / RB, Q / E), act(row) for a
//     row with data-act="pe-host" (the page's action map sends it here) and held (true while the host's own window is
//     over the game: the page ignores the pad then). request(open) (optional) is the page's openMenu / closeMenu, for
//     the host's Home button. Framed by a host that speaks the pe-* messages (PlayTab's Big Picture), the menu also
//     holds the host's rows (reload, quit, favorite...) and a promo slot; a row the host replaces (data-pe-key on the
//     page's row, e.g. "fullscreen") is hidden.
//
// The art and icon are optional: a missing file leaves the green gradient. See docs/10-boot-screens.md.
(function () {
  'use strict';
  const TEXT = {
    en: { on: 'On', off: 'Off', renderedBy: 'Rendered by', metaApi: 'Rendered with {api}', paused: 'Paused',
      game: 'Game', display: 'Display', controls: 'Sound & controls', saves: 'Saves', together: 'Play together', close: 'Resume' },
    fr: { on: 'Oui', off: 'Non', renderedBy: 'Rendu par', metaApi: 'Rendu en {api}', paused: 'Pause',
      game: 'Jeu', display: 'Affichage', controls: 'Son et commandes', saves: 'Sauvegardes', together: 'Jouer ensemble', close: 'Reprendre' },
    es: { on: 'Sí', off: 'No', renderedBy: 'Renderizado con', metaApi: 'Renderizado con {api}', paused: 'En pausa',
      game: 'Juego', display: 'Pantalla', controls: 'Sonido y controles', saves: 'Partidas', together: 'Jugar juntos', close: 'Continuar' },
    de: { on: 'An', off: 'Aus', renderedBy: 'Gerendert mit', metaApi: 'Gerendert mit {api}', paused: 'Pausiert',
      game: 'Spiel', display: 'Anzeige', controls: 'Ton & Steuerung', saves: 'Spielstände', together: 'Zusammen spielen', close: 'Fortsetzen' },
    it: { on: 'Sì', off: 'No', renderedBy: 'Renderizzato con', metaApi: 'Renderizzato con {api}', paused: 'In pausa',
      game: 'Gioco', display: 'Schermo', controls: 'Audio e comandi', saves: 'Salvataggi', together: 'Gioca insieme', close: 'Riprendi' },
    pt: { on: 'Sim', off: 'Não', renderedBy: 'Renderizado com', metaApi: 'Renderizado com {api}', paused: 'Pausado',
      game: 'Jogo', display: 'Tela', controls: 'Som e controles', saves: 'Salvamentos', together: 'Jogar juntos', close: 'Continuar' },
    pl: { on: 'Wł.', off: 'Wył.', renderedBy: 'Renderowane przez', metaApi: 'Renderowane przez {api}', paused: 'Pauza',
      game: 'Gra', display: 'Ekran', controls: 'Dźwięk i sterowanie', saves: 'Zapisy', together: 'Graj razem', close: 'Wznów' },
    tr: { on: 'Açık', off: 'Kapalı', renderedBy: 'Görüntü motoru', metaApi: '{api} ile işleniyor', paused: 'Duraklatıldı',
      game: 'Oyun', display: 'Ekran', controls: 'Ses ve kontroller', saves: 'Kayıtlar', together: 'Birlikte oyna', close: 'Devam et' },
  };
  let lang = 'en', api = /[?&]backend=webgl2(&|$)/.test(location.search) || !navigator.gpu ? 'WebGL2' : 'WebGPU';
  let titleRoot = null, loadPct = null, bench = null;
  // The device check's first verdict, for the page to set the game's quality before it starts (PEBoot.device()).
  let deviceDone = null, deviceSettle = null;
  const text = (key) => ((TEXT[lang] || TEXT.en)[key] || TEXT.en[key]).replace('{api}', api);

  let markId = 0;
  function mark(anim) {
    const id = 'pe-grad-' + (++markId);
    return '<svg class="pe-mark' + (anim ? ' pe-anim' : '') + '" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="' + id +
      '" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6ff0a6"/><stop offset="1" stop-color="#1f9a55"/></linearGradient></defs>' +
      '<path class="pe-hex" pathLength="1" d="M32 5 55.4 18.5v27L32 59 8.6 45.5v-27Z" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linejoin="round"/>' +
      '<path class="pe-chev" d="M17 23.5 25.5 32 17 40.5" fill="none" stroke="url(#' + id + ')" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path class="pe-play-tri" d="M28 20.5v23c0 1.2 1.3 1.9 2.3 1.3l18.4-11.5c1-.6 1-2 0-2.6L30.3 19.2c-1-.6-2.3.1-2.3 1.3Z" fill="url(#' + id + ')"/></svg>';
  }
  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html) e.innerHTML = html;
    return e;
  }
  function refresh() {
    document.querySelectorAll('[data-pe-api]').forEach((e) => { e.textContent = api; });
    document.querySelectorAll('[data-pe-tx]').forEach((e) => { e.textContent = text(e.dataset.peTx); });
    document.querySelectorAll('[data-pe-tx-label]').forEach((e) => { e.setAttribute('aria-label', text(e.dataset.peTxLabel)); });
  }
  function icon() {
    const i = el('i', 'pe-icon');
    i.setAttribute('aria-hidden', 'true');
    return i;
  }
  // Shape of the icon slot: 'wide' (PSP ICON0, a frame), 'square', or 'cover' (a box cover, portrait).
  function setShape(shape) {
    const h = document.documentElement.classList;
    h.toggle('pe-icon-square', shape === 'square');
    h.toggle('pe-icon-cover', shape === 'cover');
  }
  function art() {
    const f = document.createDocumentFragment();
    const a = el('div', 'pe-art');
    a.setAttribute('aria-hidden', 'true');
    f.append(a);
    return f;
  }
  // The game's key art and icon; a missing file is skipped. The URL goes in absolute: a url() inside a custom property
  // resolves against the stylesheet that uses it (/playengine/ui/), not against the page.
  // Pictures go to CSS as blob: URLs read in CORS mode: a cross-origin url() in CSS is refused in a cross-origin isolated
  // page (COEP require-corp, needed for SharedArrayBuffer) unless the host sends CORP, which IGDB does not; it does send
  // Access-Control-Allow-Origin. Tries each URL in turn (the IGDB picture, then the port's own).
  function loadImage(urls, prop, cls) {
    const url = urls.shift();
    if (!url) return;
    fetch(url, { mode: 'cors' }).then((r) => {
      if (!r.ok) throw new Error(r.status);
      return r.blob();
    }).then((b) => {
      const h = document.documentElement;
      h.style.setProperty(prop, 'url("' + URL.createObjectURL(b) + '")');
      h.classList.add(cls);
    }).catch(() => loadImage(urls, prop, cls));
  }

  // Device check on the title screen, the card PlayTab Big Picture shows ("Your device"): the same ~2 s measure as Big
  // Picture's welcome test (bigpicture.js bnRun), nothing sent anywhere. Unlike Big Picture's fixed tiers, the verdict
  // comes from what PlayEngine needs for the console (NEEDS: one profile per console, measured in game on a demanding
  // game of that console on the reference machine, never game by game): how busy the busiest emulation thread is, how
  // many threads work, the GPU time of a frame at the console's native resolution and the memory the tab holds. Scaled
  // by how this device scores against the reference machine, that gives the load here. The result is kept on the device (localStorage) for 7 days.
  const BENCH_TX = {
    en: {"t": "Your device", "run": "Testing…", "done": "Tested", "gpu": "Graphics", "cpu": "Processor", "br": "Browser", "cores": "{n} cores", "unk": "Unknown", "web": "Web games", "l2": "Smooth", "l1": "Stutters", "l0": "Too slow", "lx": "Needs Chrome", "ss": "Your browser isn’t using your graphics card: games will be slow.", "fail": "Your device didn’t answer the test in time: PS2, Xbox, 360, PS3 and PC games will probably be too heavy.", "p2": "Your device is powerful enough for this game: it should run fine.", "p1": "Your device is a bit weak for this game: it starts, but may slow down in busy scenes.", "p0": "Your device isn’t powerful enough for this game: it may freeze or run too slowly to play.", "px": "PS2, Xbox, 360, PS3 and PC games need Chrome, Edge, Brave or Opera.", "again": "Run the test again", "ram": "Memory","you":"You","rec":"Recommended","score":"score","gb":"GB"},
    fr: {"t": "Ton appareil", "run": "Test en cours…", "done": "Testé", "gpu": "Carte graphique", "cpu": "Processeur", "br": "Navigateur", "cores": "{n} cœurs", "unk": "Inconnu", "web": "Jeux web", "l2": "Fluide", "l1": "Saccades", "l0": "Trop lent", "lx": "Chrome requis", "ss": "Ton navigateur n’utilise pas ta carte graphique : les jeux seront lents.", "fail": "Ton appareil n’a pas fini le test à temps : les jeux PS2, Xbox, 360, PS3 et PC seront sans doute trop lourds.", "p2": "Ton appareil a assez de puissance pour ce jeu : il devrait tourner sans souci.", "p1": "Ton appareil est un peu juste pour ce jeu : il se lance, mais peut ralentir dans les scènes chargées.", "p0": "Ton appareil n’a pas assez de puissance pour ce jeu : il risque de geler ou d’aller trop lentement pour être joué.", "px": "Les jeux PS2, Xbox, 360, PS3 et PC demandent Chrome, Edge, Brave ou Opera.", "again": "Refaire le test", "ram": "Mémoire","you":"Toi","rec":"Recommandé","score":"score","gb":"Go"},
    es: {"t": "Tu dispositivo", "run": "Probando…", "done": "Probado", "gpu": "Gráfica", "cpu": "Procesador", "br": "Navegador", "cores": "{n} núcleos", "unk": "Desconocido", "web": "Juegos web", "l2": "Fluido", "l1": "Tirones", "l0": "Muy lento", "lx": "Requiere Chrome", "ss": "Tu navegador no usa tu tarjeta gráfica: los juegos irán lentos.", "fail": "Tu dispositivo no terminó la prueba a tiempo: los juegos de PS2, Xbox, 360, PS3 y PC seguramente serán demasiado pesados.", "p2": "Tu dispositivo tiene potencia de sobra para este juego: debería ir bien.", "p1": "Tu dispositivo va algo justo para este juego: arranca, pero puede ralentizarse en las escenas cargadas.", "p0": "Tu dispositivo no tiene potencia suficiente para este juego: puede congelarse o ir demasiado lento para jugar.", "px": "Los juegos de PS2, Xbox, 360, PS3 y PC necesitan Chrome, Edge, Brave u Opera.", "again": "Repetir la prueba", "ram": "Memoria","you":"Tú","rec":"Recomendado","score":"puntuación","gb":"GB"},
    de: {"t": "Dein Gerät", "run": "Test läuft…", "done": "Getestet", "gpu": "Grafikkarte", "cpu": "Prozessor", "br": "Browser", "cores": "{n} Kerne", "unk": "Unbekannt", "web": "Webspiele", "l2": "Flüssig", "l1": "Ruckler", "l0": "Zu langsam", "lx": "Chrome nötig", "ss": "Dein Browser nutzt deine Grafikkarte nicht: Spiele werden langsam.", "fail": "Dein Gerät hat den Test nicht rechtzeitig beendet: PS2-, Xbox-, 360-, PS3- und PC-Spiele sind wohl zu schwer.", "p2": "Dein Gerät ist stark genug für dieses Spiel: Es sollte gut laufen.", "p1": "Dein Gerät ist für dieses Spiel etwas knapp: Es startet, kann aber in vollen Szenen ruckeln.", "p0": "Dein Gerät ist für dieses Spiel nicht stark genug: Es kann einfrieren oder zu langsam zum Spielen laufen.", "px": "PS2-, Xbox-, 360-, PS3- und PC-Spiele brauchen Chrome, Edge, Brave oder Opera.", "again": "Test wiederholen", "ram": "Arbeitsspeicher","you":"Du","rec":"Empfohlen","score":"Wert","gb":"GB"},
    it: {"t": "Il tuo dispositivo", "run": "Test in corso…", "done": "Testato", "gpu": "Scheda video", "cpu": "Processore", "br": "Browser", "cores": "{n} core", "unk": "Sconosciuto", "web": "Giochi web", "l2": "Fluido", "l1": "Scatti", "l0": "Troppo lento", "lx": "Serve Chrome", "ss": "Il tuo browser non usa la scheda grafica: i giochi saranno lenti.", "fail": "Il tuo dispositivo non ha finito il test in tempo: i giochi PS2, Xbox, 360, PS3 e PC saranno probabilmente troppo pesanti.", "p2": "Il tuo dispositivo è abbastanza potente per questo gioco: dovrebbe andare bene.", "p1": "Il tuo dispositivo è un po’ al limite per questo gioco: parte, ma può rallentare nelle scene affollate.", "p0": "Il tuo dispositivo non è abbastanza potente per questo gioco: può bloccarsi o andare troppo lento per giocare.", "px": "I giochi PS2, Xbox, 360, PS3 e PC richiedono Chrome, Edge, Brave o Opera.", "again": "Ripeti il test", "ram": "Memoria","you":"Tu","rec":"Consigliato","score":"punteggio","gb":"GB"},
    pt: {"t": "Seu dispositivo", "run": "Testando…", "done": "Testado", "gpu": "Placa de vídeo", "cpu": "Processador", "br": "Navegador", "cores": "{n} núcleos", "unk": "Desconhecido", "web": "Jogos web", "l2": "Fluido", "l1": "Travadas", "l0": "Lento demais", "lx": "Precisa do Chrome", "ss": "Seu navegador não está usando a placa de vídeo: os jogos vão ficar lentos.", "fail": "Seu dispositivo não terminou o teste a tempo: jogos de PS2, Xbox, 360, PS3 e PC provavelmente serão pesados demais.", "p2": "Seu dispositivo tem potência suficiente para este jogo: ele deve rodar bem.", "p1": "Seu dispositivo está no limite para este jogo: ele abre, mas pode ficar lento nas cenas mais pesadas.", "p0": "Seu dispositivo não tem potência suficiente para este jogo: ele pode travar ou ficar lento demais para jogar.", "px": "Jogos de PS2, Xbox, 360, PS3 e PC precisam do Chrome, Edge, Brave ou Opera.", "again": "Refazer o teste", "ram": "Memória","you":"Você","rec":"Recomendado","score":"pontuação","gb":"GB"},
    pl: {"t": "Twoje urządzenie", "run": "Test trwa…", "done": "Sprawdzone", "gpu": "Karta graficzna", "cpu": "Procesor", "br": "Przeglądarka", "cores": "{n} rdzeni", "unk": "Nieznana", "web": "Gry webowe", "l2": "Płynnie", "l1": "Przycięcia", "l0": "Za wolno", "lx": "Wymaga Chrome", "ss": "Twoja przeglądarka nie używa karty graficznej: gry będą wolne.", "fail": "Twoje urządzenie nie skończyło testu na czas: gry z PS2, Xbox, 360, PS3 i PC będą pewnie za ciężkie.", "p2": "Twoje urządzenie ma dość mocy na tę grę: powinna działać bez problemu.", "p1": "Twoje urządzenie jest trochę za słabe na tę grę: uruchomi się, ale może zwalniać w trudniejszych scenach.", "p0": "Twoje urządzenie ma za mało mocy na tę grę: może się zawieszać albo działać za wolno, by grać.", "px": "Gry z PS2, Xbox, 360, PS3 i PC wymagają Chrome, Edge, Brave lub Opery.", "again": "Powtórz test", "ram": "Pamięć","you":"Ty","rec":"Zalecane","score":"wynik","gb":"GB"},
    tr: {"t": "Cihazın", "run": "Test ediliyor…", "done": "Test edildi", "gpu": "Ekran kartı", "cpu": "İşlemci", "br": "Tarayıcı", "cores": "{n} çekirdek", "unk": "Bilinmiyor", "web": "Web oyunları", "l2": "Akıcı", "l1": "Takılmalar", "l0": "Çok yavaş", "lx": "Chrome gerekli", "ss": "Tarayıcın ekran kartını kullanmıyor: oyunlar yavaş olacak.", "fail": "Cihazın testi zamanında bitiremedi: PS2, Xbox, 360, PS3 ve PC oyunları muhtemelen çok ağır olacak.", "p2": "Cihazın bu oyun için yeterince güçlü: sorunsuz çalışmalı.", "p1": "Cihazın bu oyun için biraz zayıf: oyun açılır ama kalabalık sahnelerde yavaşlayabilir.", "p0": "Cihazın bu oyun için yeterince güçlü değil: donabilir ya da oynanamayacak kadar yavaş çalışabilir.", "px": "PS2, Xbox, 360, PS3 ve PC oyunları Chrome, Edge, Brave veya Opera ister.", "again": "Testi yeniden yap", "ram": "Bellek","you":"Sen","rec":"Önerilen","score":"puan","gb":"GB"},
  };
  const btx = (k) => (BENCH_TX[lang] || BENCH_TX.en)[k] || BENCH_TX.en[k];
  // Scores of the reference machine (where NEEDS is measured) on the same test.
  const BENCH_REF = { cpu: 216, fps: 2500 } // Ryzen 5000 desktop + Radeon RX 6700 XT, Chrome;
  // What a demanding game of each console needs, measured in game on the reference machine (see docs/10-boot-screens.md):
  // fps the game's native rate, cpu the busy fraction of its busiest thread, threads that work, gpuMs per frame at the
  // native resolution, memMB the tab's memory.
  const NEEDS = {
    // PS2: Canis Canem Edit on PlayEngine (WebGPU), school grounds, a picture every vblank at 1x: the VU thread is the
    // busiest (46 %), GPU 2.7 ms a frame (timestamp queries). memMB not measured yet (heap 443 MB).
    ps2: { fps: 60, cpu: 0.46, threads: 6, gpuMs: 2.7, memMB: 1100,
      // The same game on a phone (Xiaomi 25053PC47G, Adreno 825, Chrome 158, 2026-12-14; test scores cpu 80, fps 135):
      // busiest thread 68 % (emulation and VU), GPU 17.5 ms a picture at 1x. Scaled from the desktop alone, this phone
      // read "too slow" on both while the game ran at full speed: a phone's scores do not scale like a desktop's.
      phone: { ref: { cpu: 80, fps: 135 }, cpu: 0.68, gpuMs: 17.5 } },
    // PROVISIONAL until measured in game on the console's heavy game.
    psp: { fps: 60, cpu: 0.35, threads: 4, gpuMs: 0.8, memMB: 600 },
    // Xbox: Spider-Man 2 on PlayEngine (WebGPU), swinging through the city, 60 distinct pictures a second: the busiest
    // thread waiting on the engine is 18 % busy (the next 13 %), GPU 0.5-0.9 ms a picture. memMB: the wasm memory is a
    // fixed 3 GB (the tab's total was not measured).
    xbox: { fps: 60, cpu: 0.18, threads: 4, gpuMs: 0.8, memMB: 3300 },
    // PS3: God of War II HD (ports/ps3, WebGPU), fights at 1080p, 2026-12-15: the game's PPU thread is busy all the
    // time and holds 30-35 pictures a second (its own code and its waits on the SPU and RSX threads), so the reference
    // machine itself reads "stutters" against 30. 8 working threads (PPU, RSX, SPUs, PlayEngine). gpuMs PROVISIONAL
    // (2-17 ms a frame seen, no timestamp queries yet). memMB: the wasm memory is a fixed 4 GB; 4000 since benchMem
    // can reserve at most 65535 pages (just under 4096 MB), so 4096 or more always read "too slow".
    ps3: { fps: 30, cpu: 1.0, threads: 8, gpuMs: 8, memMB: 4000 },
    // Xbox 360 (chip 'Xbox 360'): PROVISIONAL until measured in game on the console's heavy game after its PlayEngine
    // optimization (Red Dead Redemption or EFLC). From the WebReX ports: 30 fps games held by the game's main thread
    // (RDR, CPU bound), about 6 working threads (main, render, CP, audio, workers), wasm heap 3.5-3.7 GB.
    'xbox 360': { fps: 30, cpu: 0.85, threads: 6, gpuMs: 8, memMB: 4000 },
  };
  const BENCH_KEY = 'pe-bench', BENCH_DAYS = 7;
  let benchStop = false;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Processor, one core: packets of 4096 float, integer and memory operations per ms; best 60 ms slice of 8.
  async function benchCpu() {
    const a = new Float64Array(4096), u = new Int32Array(4096);
    let x = 1.0001, s = 0, best = 0;
    for (let k = 0; k < 8 && !benchStop; k++) {
      let n = 0;
      const t0 = performance.now();
      while (performance.now() - t0 < 60) {
        for (let i = 0; i < 4096; i++) {
          x = x * 1.0000001 + (i & 7);
          a[i] = a[(i * 7) & 4095] * 0.5 + x;
          u[i] = (u[(i + 13) & 4095] ^ Math.imul(i, -1640531535)) >>> 3;
          s += u[i] & 1;
        }
        n++;
      }
      best = Math.max(best, n / (performance.now() - t0));
      await wait(0);
    }
    return s + a[9] === -1 ? 0 : Math.round(best);
  }
  // Graphics: frames per second of a shader at 1280 x 720, the median of 40 ms slices for 0.7 s. Not the average: one
  // slice nearly always hangs for ~100 ms while the page loads, which read a 2200 fps card as 1550 (RX 6700 XT, 2026-12-20).
  function benchGpu() {
    return new Promise((res) => {
      let gl = null;
      try { gl = document.createElement('canvas').getContext('webgl', { antialias: false, depth: false, powerPreference: 'high-performance' }); } catch (_) {}
      if (!gl) return res({ fps: 0, soft: true, name: '' });
      gl.canvas.width = 1280; gl.canvas.height = 720;
      gl.viewport(0, 0, 1280, 720);
      let name = '';
      try {
        const e = gl.getExtension('WEBGL_debug_renderer_info');
        name = String(gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
      } catch (_) {}
      const sh = (t, src) => { const o = gl.createShader(t); gl.shaderSource(o, src); gl.compileShader(o); return o; };
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, 'precision highp float;uniform float t;void main(){vec2 q=gl_FragCoord.xy/720.;float v=0.;for(int i=1;i<40;i++){float f=float(i);v+=sin(q.x*f+t)*cos(q.y*f-t*.7);}gl_FragColor=vec4(v,v*.5,1.-v,1.);}'));
      gl.linkProgram(p); gl.useProgram(p);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      const ut = gl.getUniformLocation(p, 't'), px = new Uint8Array(4);
      const frame = (i) => { gl.uniform1f(ut, i * 0.01); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
      frame(0); frame(1);
      let n = 0;
      const t0 = performance.now(), slices = [];
      const done = () => {
        try { const e = gl.getExtension('WEBGL_lose_context'); if (e) e.loseContext(); } catch (_) {}
      };
      const step = () => {
        if (benchStop) { done(); return res(null); }
        const s = performance.now(), n0 = n;
        while (performance.now() - s < 40) frame(n++);
        slices.push((n - n0) / (performance.now() - s) * 1000);
        if (performance.now() - t0 < 700) return setTimeout(step, 0);
        const fps = Math.round(slices.sort((a, b) => a - b)[slices.length >> 1]);
        done();
        res({ fps, soft: /swiftshader|llvmpipe|softpipe|basic render|software|subzero/i.test(name), name });
      };
      setTimeout(step, 0);
    });
  }
  // navigator.hardwareConcurrency and deviceMemory are random values in Brave (farbling, its fingerprint protection; one
  // PC read 4 to 16 cores and 4 to 32 GB, 2026-12-20): the card neither shows nor judges them there.
  function countsKnown() { return !navigator.brave; }
  // Memory the tab can hold: reserved then dropped at once (nothing is written, so no real memory is taken).
  function benchMem(mb) {
    try {
      let m = new WebAssembly.Memory({ initial: 1, maximum: 65536 });
      m.grow(Math.min(65535, Math.ceil(mb * 16)) - 1); // pages of 64 KiB
      const ok = m.buffer.byteLength >= mb * 1048576;
      m = null;
      return ok;
    } catch (_) { return false; }
  }
  // "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)" -> "NVIDIA GeForce RTX 3060"
  function gpuName(n) {
    const m = /ANGLE \([^,]*,\s*([^,]+?)(?:\s*\(0x[0-9a-f]+\))?(?:\s+(?:Direct3D|OpenGL|Vulkan|Metal)[^,]*)?,/i.exec(n || '');
    return (m ? m[1] : n || '').replace(/\((R|TM)\)/gi, '').trim();
  }
  function browserName() {
    const ua = navigator.userAgent, v = (re) => { const m = re.exec(ua); return m ? ' ' + m[1] : ''; };
    if (/; wv\)/.test(ua)) return 'WebView Android' + v(/Chrome\/(\d+)/);
    if (/Edg[A-Z]*\//.test(ua)) return 'Edge' + v(/Edg[A-Z]*\/(\d+)/);
    if (/OPR\/|OPT\//.test(ua)) return 'Opera' + v(/(?:OPR|OPT)\/(\d+)/);
    if (navigator.brave) return 'Brave' + v(/Chrome\/(\d+)/);
    if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet' + v(/SamsungBrowser\/(\d+)/);
    if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox' + v(/(?:Firefox|FxiOS)\/(\d+)/);
    if (/CriOS\/|Chrome\//.test(ua)) return 'Chrome' + v(/(?:CriOS|Chrome)\/(\d+)/);
    if (/Safari\//.test(ua)) return 'Safari' + v(/Version\/(\d+(?:\.\d+)?)/);
    return '';
  }
  async function benchOnce() {
    const cpu = await benchCpu();
    const gpu = benchStop ? null : await benchGpu();
    if (!gpu || !cpu) return null;
    return { cpu, fps: gpu.fps, soft: gpu.soft, gpu: gpuName(gpu.name), cores: navigator.hardwareConcurrency || 0,
      mem: navigator.deviceMemory || 0, at: Date.now() };
  }
  // A first result that would cost the player quality (a level below smooth, or less than render scale 3) is measured a
  // second time, 1 s later, and the better score of each kept: the engine starting or another program can only lower a
  // score, never raise it. A second test that takes over 4 s is dropped (the card gives up on the whole at 10 s).
  async function benchRun(n) {
    const r = await benchOnce();
    if (r && !r.soft && (verdict(r, n).all < 2 || gpuShare(r, n) * 3 > 0.8)) {
      const again = await Promise.race([wait(1000).then(benchOnce).catch(() => null), wait(5000).then(() => null)]);
      if (again) { r.cpu = Math.max(r.cpu, again.cpu); r.fps = Math.max(r.fps, again.fps); }
    }
    if (r) try { localStorage.setItem(BENCH_KEY, JSON.stringify(r)); } catch (_) {}
    return r;
  }
  function benchKept() {
    try {
      const r = JSON.parse(localStorage.getItem(BENCH_KEY) || 'null');
      return r && r.cpu && Date.now() - r.at < BENCH_DAYS * 864e5 ? r : null;
    } catch (_) { return null; }
  }
  // Load of each resource here, 1 = all of it, from the game's needs and this device's scores.
  // Levels: 2 smooth (load up to 80 %), 1 may stutter (up to 115 %: the engine's frame pacing absorbs short peaks),
  // 0 too slow.
  // Phones and tablets (touch only) are measured against the console's phone point when it has one (NEEDS.<console>.phone),
  // computers against the reference machine.
  const HANDHELD = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  function base(n) {
    return HANDHELD && n.phone ? { ref: n.phone.ref, cpu: n.phone.cpu, gpuMs: n.phone.gpuMs } : { ref: BENCH_REF, cpu: n.cpu, gpuMs: n.gpuMs };
  }
  function gpuShare(r, n) {
    const b = base(n);
    return r.soft ? Infinity : b.gpuMs * b.ref.fps / Math.max(1, r.fps) / (1000 / (n.fps || 60));
  }
  function verdict(r, n) {
    const lv = (load) => (load <= 0.8 ? 2 : load <= 1.15 ? 1 : 0);
    const b = base(n);
    const cores = countsKnown() ? r.cores : 0, gb = countsKnown() ? r.mem : 0;
    const cpu = Math.min(lv(b.cpu * b.ref.cpu / r.cpu), cores && cores < n.threads ? (cores < n.threads - 1 ? 0 : 1) : 2);
    const gpu = lv(gpuShare(r, n));
    const mem = !n.memMB || benchMem(n.memMB) ? (gb && gb * 1024 < n.memMB * 2 ? 1 : 2) : 0;
    return { cpu, gpu, mem, all: Math.min(cpu, gpu, mem) };
  }
  // The quality this device gets, from the same test (docs/07-console-ports, "the quality follows the device"): the
  // levels, the GPU's share of a frame at the console's native resolution, and the highest render scale (1 .. max)
  // whose share stays under the margin: 80 % on a computer, 50 % on a phone or tablet (they heat up and slow down).
  // The share grows with the scale, not with its square: on the reference machine Canis Canem Edit holds 3x (9 times
  // the pixels) at 16 % at 1x, so a GS frame is not all fill. PlayEngine's dynamic resolution steps down if it is
  // wrong for a device. A device that did not finish the test in time gets the lowest quality.
  function quality(r, n) {
    if (!r) return { cpu: 0, gpu: 0, mem: 0, all: 0, gpuLoad: Infinity, scale: () => 1 };
    const v = verdict(r, n), gpuLoad = gpuShare(r, n);
    // gameMs: the game's own GPU ms per native frame at 1x on the reference machine, when it was measured (a light 2D
    // game is not held to the console's heavy one).
    return { ...v, gpuLoad, scale(max, handheld, gameMs) {
      const load = gameMs ? gpuLoad * gameMs / n.gpuMs : gpuLoad;
      let s = 1;
      while (s < max && load * (s + 1) <= (handheld ? 0.5 : 0.8)) s++;
      return s;
    } };
  }
  // What the console needs, said as this test's terms: the scores and sizes at which every level reads smooth.
  function recommended(n) {
    const budget = 1000 / (n.fps || 60), up5 = (v) => Math.ceil(v / 5) * 5;
    const b = base(n);
    return { cpu: up5(b.cpu * b.ref.cpu / 0.8), cores: n.threads, gpu: up5(b.gpuMs * b.ref.fps / (0.8 * budget)),
      memGB: Math.ceil(n.memMB * 2 / 1024) };
  }
  function benchCard(console_, after) {
    const card = el('aside', 'pe-bench');
    card.setAttribute('aria-live', 'polite');
    card.innerHTML =
      '<div class="pe-bench-h"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 17a8.5 8.5 0 1 1 15 0"/><path d="m12 13 3.5-4"/>' +
      '<circle cx="12" cy="13" r="1.2"/></svg><b data-bt="t"></b><span class="pe-bench-st"></span></div>' +
      '<dl class="pe-bench-spec"><div><dt data-bt="br"></dt><dd data-k="br"></dd></div></dl><div class="pe-bench-bar"><i></i></div>' +
      '<div class="pe-bench-rows">' + ['cpu', 'gpu', 'ram'].map((k) => '<div class="pe-bench-row pe-sk" data-r="' + k + '"><div class="pe-bench-rh"><span data-bt="' + k +
        '"></span><span class="pe-bench-lv"><i></i><span>—</span></span></div><dl class="pe-bench-vs"><div><dt data-bt="you"></dt><dd data-you></dd></div>' +
        '<div><dt data-bt="rec"></dt><dd data-rec></dd></div></dl></div>').join('') + '</div>' +
      '<p class="pe-bench-sum"></p><button type="button" class="pe-bench-again" data-bt="again"></button>';
    const q = (s) => card.querySelector(s);
    let state = 'run', res = null, lv = null, needs = NEEDS[console_] || NEEDS.ps2;
    const draw = () => {
      card.querySelectorAll('[data-bt]').forEach((e) => { e.textContent = btx(e.dataset.bt); });
      q('[data-k=br]').textContent = browserName() || btx('unk');
      // You / recommended, per resource: graphics card name and score, cores and score, memory.
      const known = countsKnown(), c = known ? (res && res.cores) || navigator.hardwareConcurrency || 0 : 0, m = known ? (res && res.mem) || navigator.deviceMemory || 0 : 0;
      const sc = (v) => btx('score') + ' ' + v, rc = recommended(needs), gb = (v) => v + ' ' + btx('gb');
      const you = {
        cpu: [c ? btx('cores').replace('{n}', c) : '', res ? sc(res.cpu) : ''],
        gpu: [(res && res.gpu) || '', res ? sc(res.fps) : ''],
        ram: [m ? (m >= 8 ? '8+ ' + btx('gb') : gb(m)) : ''],
      };
      const rec = { cpu: [btx('cores').replace('{n}', rc.cores), sc(rc.cpu)], gpu: [sc(rc.gpu)], ram: [gb(rc.memGB)] };
      ['cpu', 'gpu', 'ram'].forEach((k) => {
        const row = q('[data-r=' + k + ']'), y = you[k].filter(Boolean).join(' · ');
        const yd = row.querySelector('[data-you]');
        yd.textContent = yd.title = y || (state === 'run' ? '…' : btx('unk'));
        row.querySelector('[data-rec]').textContent = rec[k].join(' · ');
      });
      q('.pe-bench-st').textContent = btx(state === 'run' ? 'run' : 'done');
      card.classList.toggle('pe-done', state !== 'run');
      const sum = q('.pe-bench-sum');
      if (state === 'fail') { sum.className = 'pe-bench-sum pe-l0'; sum.textContent = btx('fail'); }
      if (!lv) return;
      [['cpu', lv.cpu], ['gpu', lv.gpu], ['ram', lv.mem]].forEach(([k, l]) => {
        const row = q('[data-r=' + k + ']');
        row.className = 'pe-bench-row pe-l' + l;
        row.querySelector('.pe-bench-lv span').textContent = btx('l' + l);
      });
      sum.className = 'pe-bench-sum pe-l' + lv.all;
      sum.textContent = res.soft ? btx('ss') : btx('p' + lv.all);
    };
    const run = (fresh) => {
      const kept = fresh ? null : benchKept();
      state = kept ? 'done' : 'run'; res = kept; lv = null;
      card.querySelectorAll('.pe-bench-row').forEach((r) => { r.className = 'pe-bench-row pe-sk'; r.querySelector('.pe-bench-lv span').textContent = '—'; });
      q('.pe-bench-sum').textContent = '';
      const bar = q('.pe-bench-bar i'), t0 = performance.now();
      const tick = () => { if (state === 'run' && !benchStop) { bar.style.width = Math.min(96, (performance.now() - t0) / 18) + '%'; requestAnimationFrame(tick); } };
      requestAnimationFrame(tick);
      const got = kept ? Promise.resolve(kept) : Promise.race([benchRun(needs).catch(() => null), wait(10000).then(() => null)]);
      got.then((r) => {
        if (benchStop) return;
        res = r; state = r ? 'done' : 'fail';
        lv = r ? verdict(r, needs) : null;
        if (deviceSettle) { deviceSettle(quality(r, needs)); deviceSettle = null; }
        draw();
      });
      draw();
    };
    q('.pe-bench-again').addEventListener('click', () => { if (state !== 'run') run(true); });
    card._draw = draw;
    // After the title screen's own entrance, so the test does not take its frames. A fresh test also waits for the
    // page's `benchAfter` (title option, a promise; 20 s at most): an X360 page compiles a 117 MB wasm on every core
    // while the title shows, and a test beside it read the CPU as too slow (EFLC, 2026-12-17). A kept result shows at once.
    setTimeout(() => { if (benchKept() || !after) run(false); else Promise.race([after.catch(() => {}), wait(20000)]).then(() => run(false)); }, 900);
    return card;
  }

  const PEBoot = {
    title(o) {
      titleRoot = o.root;
      lang = o.lang || lang;
      // The pictures PlayTab Big Picture shows for this game (IGDB banner and cover), written next to the page at build
      // time by tools/game_art.py; without them, the port's own pictures.
      fetch(o.artJson || 'pe-art.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((j) => {
        loadImage([j.art, o.art].filter(Boolean), '--pe-art-url', 'pe-has-art');
        setShape(j.cover ? 'cover' : o.iconShape || 'wide');
        loadImage([j.cover, o.icon].filter(Boolean), '--pe-icon-url', 'pe-has-icon');
      });
      const root = o.root, panel = o.panel;
      root.classList.add('pe-title');
      panel.classList.add('pe-panel');
      const brand = el('header', 'pe-brand pe-anim', mark(false) + '<span class="pe-word">Play<b>Engine</b></span><span class="pe-api" data-pe-api></span>');
      brand.setAttribute('aria-hidden', 'true');
      root.prepend(art(), el('div', 'pe-shade'), el('div', 'pe-grain'), brand);
      const eyebrow = panel.querySelector('.eyebrow');
      if (eyebrow) {
        const label = el('span');
        label.append(...eyebrow.childNodes);
        // The page's translation keeps writing into the label, not over the chip.
        if (eyebrow.dataset.tx) { label.dataset.tx = eyebrow.dataset.tx; delete eyebrow.dataset.tx; }
        const chip = el('span', 'pe-chip');
        chip.textContent = o.chip || '';
        eyebrow.classList.add('pe-eyebrow');
        eyebrow.append(chip, label);
      }
      const h1 = panel.querySelector('h1');
      if (h1) {
        const box = el('div', 'pe-titlebox');
        h1.replaceWith(box);
        box.append(icon(), h1);
        const meta = el('p', 'pe-meta');
        meta.dataset.peTx = 'metaApi';
        box.after(meta);
      }
      const load = panel.querySelector('.pe-load');
      if (load) {
        const head = el('div', 'pe-load-head');
        const status = load.querySelector('p');
        load.prepend(head);
        if (status) head.append(status);
        loadPct = el('span', 'pe-load-pct');
        head.append(loadPct);
      }
      if (o.bench !== false) {
        deviceDone = new Promise((done) => { deviceSettle = done; });
        bench = benchCard(String(o.chip || '').toLowerCase(), o.benchAfter);
        root.append(bench);
      }
      refresh();
    },
    loadProgress(f) {
      if (loadPct) loadPct.textContent = typeof f === 'number' ? Math.round(Math.max(0, Math.min(1, f)) * 100) + ' %' : '';
    },
    failed() { if (titleRoot) titleRoot.classList.add('pe-failed'); },
    leaveTitle() {
      if (!titleRoot) return Promise.resolve();
      benchStop = true; // the test never runs while the game does
      if (deviceSettle) { deviceSettle(null); deviceSettle = null; }
      titleRoot.classList.add('pe-leaving');
      return new Promise((done) => setTimeout(done, 650));
    },
    // Resolves once the title screen's device check has its first verdict (kept from an earlier visit: at once), with
    // { cpu, gpu, mem, all } levels (2 smooth, 1 may stutter, 0 too slow), gpuLoad and scale(max, handheld); null when
    // there is no check (bench: false) or the game started first.
    device() { return deviceDone || Promise.resolve(null); },
    setApi(name) {
      api = /webgl/i.test(name) ? 'WebGL2' : 'WebGPU';
      refresh();
    },
    setLang(l) {
      lang = l;
      refresh();
      if (bench) bench._draw();
    },
    menu(o) {
      const root = o.root, stage = o.stage, body = root.querySelector('.pe-menu-body');
      const secs = [...body.querySelectorAll(':scope > .pe-sec')];
      root.classList.add('pe-menu');
      root.setAttribute('aria-labelledby', 'pe-menu-game');
      stage.classList.add('pe-menu-lift');

      const room = el('div', 'pe-menu-room');
      room.setAttribute('aria-hidden', 'true');
      room.append(art());
      document.body.append(room);

      // The card is the hole the game shows through; a click on it resumes, as the Resume row does.
      const card = el('button', 'pe-menu-card', '<span class="pe-menu-paused"><i></i><span data-pe-tx="paused"></span></span>');
      card.type = 'button';
      card.tabIndex = -1;
      card.dataset.act = 'resume';
      card.setAttribute('aria-hidden', 'true');
      const head = el('div', 'pe-menu-head');
      const name = el('div', 'pe-menu-name', '<p class="pe-menu-chip"><span class="pe-chip"></span></p><h2 id="pe-menu-game"></h2>');
      name.querySelector('.pe-chip').textContent = o.chip || '';
      name.querySelector('h2').textContent = o.game || '';
      head.append(icon(), name);
      const brand = el('p', 'pe-menu-brand', mark(false) + '<span data-pe-tx="renderedBy"></span><span>PlayEngine</span><span class="pe-api" data-pe-api></span>');
      const side = el('div', 'pe-menu-side');
      side.append(card, head, brand);
      if (o.info) { o.info.classList.add('pe-menu-info'); side.append(o.info); }

      const tabs = el('div', 'pe-tabs', '<b class="pe-cap pe-cap-pad">LB</b><b class="pe-cap pe-cap-key">Q</b>');
      tabs.setAttribute('role', 'tablist');
      const btns = secs.map((sec, i) => {
        const b = el('button', 'pe-tab');
        b.type = 'button';
        b.tabIndex = -1;
        b.setAttribute('role', 'tab');
        b.dataset.peTx = sec.dataset.tab;
        b.addEventListener('click', () => { show(i); if (o.focus) o.focus(); });
        tabs.append(b);
        return b;
      });
      const shut = el('button', 'pe-menu-x', '✕');
      shut.type = 'button';
      shut.tabIndex = -1;
      shut.dataset.act = 'resume';
      shut.dataset.peTxLabel = 'close';
      tabs.append(el('b', 'pe-cap pe-cap-pad', 'RB'), el('b', 'pe-cap pe-cap-key', 'E'), shut);
      const main = el('div', 'pe-menu-main');
      main.append(tabs, body);
      root.prepend(side, main);
      refresh();

      let cur = 0, isOpen = false, settle = 0;
      const atLaunch = () => document.documentElement.classList.contains('pe-at-launch');   // PEPage.launchMenu: no game to shrink into the card yet
      function show(i) {
        cur = i;
        secs.forEach((s, j) => s.classList.toggle('pe-on', j === i));
        btns.forEach((b, j) => b.setAttribute('aria-selected', String(j === i)));
        body.scrollTop = 0;
      }
      // A section with nothing to use in this game (no cheats, a guest's page...) has no tab.
      function measure() {
        root.classList.add('pe-measure');
        secs.forEach((s, i) => { btns[i].hidden = ![...s.querySelectorAll('.f')].some((e) => !e.disabled && e.offsetParent !== null); });
        root.classList.remove('pe-measure');
      }
      // The stage keeps its layout box; a transform moves it onto the card, whose shape is the stage's.
      function place() {
        if (!isOpen || atLaunch()) return;
        stage.style.transition = 'none';
        stage.style.transform = '';
        const s = stage.getBoundingClientRect();
        stage.style.transition = '';
        if (!s.width || !s.height) return;
        card.style.aspectRatio = s.width + ' / ' + s.height;
        report();
        // Portrait: the card keeps a third of the height at most, the menu gets the rest.
        const c0 = card.getBoundingClientRect(), capH = matchMedia('(max-aspect-ratio: 5/4)').matches ? innerHeight * 0.3 : Infinity;
        if (c0.height > capH) card.style.width = (capH * c0.width / c0.height) + 'px';
        const c = card.getBoundingClientRect(), k = c.width / s.width;
        void stage.offsetWidth;
        stage.style.setProperty('--pe-k', k);
        stage.style.transform = 'translate(' + (c.left - s.left) + 'px, ' + (c.top - s.top) + 'px) scale(' + k + ')';
      }
      addEventListener('resize', () => { if (isOpen) requestAnimationFrame(place); });

      // ---- Host: the page that frames the game (PlayTab's Big Picture) adds its rows and a promo slot, and opens this
      // menu with its Home button. Messages: docs/10-boot-screens.md. Its strings are shown as text, never as markup.
      const host = { on: false, held: false, slot: false, rows: {}, groups: {} };
      const HOST_TABS = ['game', 'display', 'controls'];
      const slot = el('div', 'pe-host-slot');
      slot.setAttribute('aria-hidden', 'true');
      side.append(slot);
      const tell = (m) => { try { parent.postMessage(m, '*'); } catch (_) {} };
      const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
      function hostGroup(tab) {
        if (host.groups[tab]) return host.groups[tab];
        const sec = secs.find((s) => s.dataset.tab === tab);
        if (!sec) return null;
        const g = el('div', 'pe-host-group');
        sec.append(g);
        return (host.groups[tab] = g);
      }
      function hostRow(it) {
        let r = host.rows[it.id];
        if (!r) {
          r = el('button', 'row act f pe-host-row');
          r.type = 'button';
          r.dataset.act = 'pe-host';
          r.dataset.peHost = it.id;
          r.append(el('span', 'pe-host-label'));
          host.rows[it.id] = r;
        }
        r.querySelector('.pe-host-label').textContent = str(it.label, 80);
        r.classList.toggle('pe-host-danger', it.tone === 'danger');
        const toggle = typeof it.on === 'boolean';
        r.classList.toggle('pe-host-toggle', toggle);
        let v = r.querySelector('.val');
        if (toggle) {
          if (!v) r.append((v = el('span', 'val')));
          v.dataset.peTx = it.on ? 'on' : 'off';
          v.textContent = text(v.dataset.peTx);
        } else if (v) v.remove();
        return r;
      }
      function hostNote(it) {
        const n = el('div', 'pe-host-note');
        if (it.title) {
          const h = el('h3');
          h.textContent = str(it.title, 80);
          n.append(h);
        }
        const pre = el('pre');
        pre.textContent = str(it.note, 2000);
        n.append(pre);
        return n;
      }
      function setHost(d) {
        host.on = true;
        host.slot = d.slot === true;
        const items = d.items.slice(0, 24).filter((it) => it && typeof it === 'object' && /^[a-z0-9-]{1,24}$/.test(it.id) && HOST_TABS.includes(it.tab));
        const ids = new Set(items.map((it) => it.id));
        Object.keys(host.rows).forEach((id) => { if (!ids.has(id)) { host.rows[id].remove(); delete host.rows[id]; } });
        HOST_TABS.forEach((tab) => {
          const kids = items.filter((it) => it.tab === tab).map((it) => (typeof it.note === 'string' ? hostNote(it) : hostRow(it)));
          const g = kids.length || host.groups[tab] ? hostGroup(tab) : null;
          if (g) g.replaceChildren(...kids);
        });
        const gone = new Set(items.map((it) => str(it.replaces, 24)).filter(Boolean));
        root.querySelectorAll('[data-pe-key]').forEach((r) => r.classList.toggle('pe-host-replaced', gone.has(r.dataset.peKey)));
        if (isOpen) requestAnimationFrame(() => { measure(); place(); });
      }
      if (window.parent !== window) {
        addEventListener('message', (e) => {
          const d = e.data;
          if (e.source !== parent || !d || typeof d !== 'object') return;
          if (d.pt === 'pe-host' && Array.isArray(d.items)) setHost(d);
          else if (d.pt === 'pe-menu' && o.request) o.request(d.a === 'toggle' ? !isOpen : d.a === 'open');
          else if (d.pt === 'pe-hold') host.held = d.on === true;
        });
        tell({ pt: 'pe-hello', v: 1 });
      }
      // The slot is the host's 300 x 250 promo, drawn by the host over this rect. The card gives up height for it; on a
      // screen too small for both, no slot.
      function placeSlot() {
        card.style.width = '';
        root.classList.toggle('pe-slot-on', host.slot && isOpen && !atLaunch());
        if (!host.slot || !isOpen || slot.offsetParent === null || atLaunch()) return null;
        const over = side.scrollHeight - side.clientHeight;
        if (over > 0) {
          const c = card.getBoundingClientRect(), h = c.height - over;
          if (h < c.height * 0.45) { root.classList.remove('pe-slot-on'); return null; }
          card.style.width = (h * c.width / c.height) + 'px';
        }
        const r = slot.getBoundingClientRect();
        return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
      }
      function report() {
        if (host.on) tell({ pt: 'pe-state', open: isOpen, slot: isOpen ? placeSlot() : null });
      }
      show(0);
      return {
        open() {
          if (isOpen) return;
          isOpen = true;
          clearTimeout(settle);
          show(0);
          document.documentElement.classList.add('pe-menu-open');
          if (!atLaunch()) document.documentElement.classList.add('pe-menu-up');
          requestAnimationFrame(() => {
            measure();
            if (btns[cur].hidden) { const i = btns.findIndex((b) => !b.hidden); if (i >= 0) { show(i); if (o.focus) o.focus(); } }
            place();
          });
        },
        close() {
          if (!isOpen) return;
          isOpen = false;
          document.documentElement.classList.remove('pe-menu-open');
          stage.style.transform = '';
          report();
          // The stage stays above the fading room until it is back in place.
          settle = setTimeout(() => document.documentElement.classList.remove('pe-menu-up'), 500);
        },
        tab(step) {
          for (let i = cur + step; i >= 0 && i < secs.length; i += step) {
            if (btns[i].hidden) continue;
            show(i);
            if (o.focus) o.focus();
            return true;
          }
          return false;
        },
        act(row) {
          if (row && row.dataset.peHost) tell({ pt: 'pe-act', id: row.dataset.peHost });
        },
        get held() { return host.held; },
      };
    },
    boot(o) {
      const tr = o.translate || ((k) => k);
      const root = el('div', 'pe-boot');
      root.setAttribute('role', 'status');
      root.setAttribute('aria-live', 'polite');
      root.append(art(), el('div', 'pe-grain'));
      const core = el('div', 'pe-boot-core');
      const ringed = el('div', 'pe-ringed pe-anim', '<i class="pe-halo"></i><i class="pe-orbit"></i><i class="pe-orbit pe-o2"></i>' + mark(false));
      ringed.setAttribute('aria-hidden', 'true');
      const h2 = el('h2');
      h2.dataset.tx = o.title;
      h2.textContent = tr(o.title);
      const list = el('ol', 'pe-steps');
      const steps = (o.steps || []).map((s) => {
        const li = el('li', 'pe-step', '<i class="pe-dot"></i>');
        const b = el('b');
        b.dataset.tx = s.tx;
        b.textContent = tr(s.tx);
        const d = el('span', 'pe-detail num');
        if (s.detailTx) { d.dataset.tx = s.detailTx; d.textContent = tr(s.detailTx); }
        li.append(b, d);
        let bar = null;
        if (s.bar) { bar = el('div', 'bar busy', '<i></i>'); bar.hidden = true; bar.style.gridColumn = '2'; li.append(bar); }
        list.append(li);
        return { li, d, bar };
      });
      core.append(ringed, h2, list);
      const band = el('div', 'pe-band');
      const info = el('div', 'pe-band-info');
      const top = el('div', 'pe-band-top');
      const game = el('b');
      game.textContent = o.game || '';
      const pct = el('span', 'pe-boot-pct');
      top.append(game, pct);
      const meter = el('div', 'pe-meter', '<i></i>');
      const foot = el('div', 'pe-band-foot');
      const note = el('p', 'pe-note');
      if (o.note) { note.dataset.tx = o.note; note.textContent = tr(o.note); }
      const brand = el('span', 'pe-brand', mark(false) + '<span data-pe-tx="renderedBy"></span><span>PlayEngine</span><span class="pe-api" data-pe-api></span>');
      foot.append(note, brand);
      info.append(top, meter, foot);
      band.append(icon(), info);
      root.append(core, band);
      document.body.append(root);
      refresh();
      const ctl = {
        el: root,
        set(i, state) { if (steps[i]) steps[i].li.dataset.state = state || ''; },
        detail(i) { return steps[i] && steps[i].d; },
        bar(i) { return steps[i] && steps[i].bar; },
        progress(f) {
          f = Math.max(0, Math.min(1, f));
          root.style.setProperty('--pe-done', f);
          pct.textContent = Math.round(f * 100) + ' %';
        },
        leave() {
          root.classList.add('pe-leaving');
          return new Promise((done) => setTimeout(() => { root.remove(); done(); }, 600));
        },
      };
      ctl.progress(0);
      return ctl;
    },
  };
  window.PEBoot = PEBoot;
})();
