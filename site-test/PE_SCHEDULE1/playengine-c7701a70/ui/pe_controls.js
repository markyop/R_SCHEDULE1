// PlayEngine "Game controls" window, shared by every port (RULE 7, docs/10 § Game controls). Load pe_controls.css with it.
// The menu row opens a window in the menu's place with 4 tabs: Controller (the pad drawn, a line from each button to what it does in
// THIS game), Keyboard (the keys the game uses lit), Mouse, Touch. The drawing, keyboard and tabs follow PlayTab's Big Picture
// "Test the controls" page. A port gives ONE list of the game's own actions; what the game does not use is not drawn.
//
//   const controlsUi = PEControls.create({ name: 'Plague Inc', focus: focusMain, actions: {
//     pad:   { a: 'Jump', b: 'Back', x: 'Interact', y: 'Map', lb, rb, lt, rt, view, menu, stick: 'Move', rstick: 'Look', dpad: 'Select' },
//     keys:  { KeyW: 'Forward', Space: 'Jump', Escape: { en: 'Pause', fr: 'Pause' } },   // KeyboardEvent.code; the label follows the player's layout
//     mouse: { move: 'Look', left: 'Fire', right: 'Aim', middle, wheel },
//     touch: { stick: 'Move', look: 'Look', buttons: 'Jump, attack' } } });             // each text: a string or { en, fr, es, de, it, pt, pl, tr }
//   page actions: controls: (el) => controlsUi.act(el); refreshOptions(): controlsUi.paint(); closeMenu(): controlsUi.close();
//   back(): if (controlsUi.close()) focusMain(); else closeMenu();       row: <button class="row act f pe-ct-open" type="button" data-act="controls">
//   `printed: true` (create / forPage): the game reads the printed letter (e.key, FNA / PC ports), so a `KeyX` entry means the key that PRINTS X on the player's
//   layout (AZERTY: KeyZ lights the key labelled Z), not the physical KeyX. Default: physical keys (KeyboardEvent.code).
//   PEControls.setLang(l)                                 the page's language switch (PEPage.setLang calls it when both are loaded)
//
// Discovery (RULE 7: every port finds what its game reads, as it finds its pipelines). Where the port's input layer hands a button, key or
// mouse input to the game, call PEControls.read({ pad: 0 | 'a' | 'stick' }) / read({ key: 'KeyW' }) / read({ mouse: 'left' }); with
// ?pe-learn=1 in the address it records them (kept in this browser), PEControls.learned() returns { pad, keys, mouse } to copy into
// `actions` with the game's own words. Off by default: read() then costs nothing.
(function () {
  'use strict';
  const TX = {
    en: {"controls":"Game controls","back":"Back","pad":"Controller","kb":"Keyboard","mouse":"Mouse","touch":"Touch","stick":"Left stick","rstick":"Right stick","dpad":"D-pad","see":"Show as {n}","other":"Other controllers use the Xbox layout.","kbn":"Highlighted keys do something in this game.","none":"Not used in this game.","mMove":"Mouse movement","mLeft":"Left click","mRight":"Right click","mMiddle":"Middle click","mWheel":"Wheel","tStick":"Left stick","tLook":"Right side of the screen","tBtn":"Buttons","tNote":"Move, resize or hide the buttons in the touch layout editor (menu)."},
    fr: {"controls":"Commandes du jeu","back":"Retour","pad":"Manette","kb":"Clavier","mouse":"Souris","touch":"Tactile","stick":"Joystick gauche","rstick":"Joystick droit","dpad":"Croix","see":"Voir en {n}","other":"Les autres manettes suivent le schéma Xbox.","kbn":"Les touches en couleur font une action dans ce jeu.","none":"Non utilisé dans ce jeu.","mMove":"Mouvement de la souris","mLeft":"Clic gauche","mRight":"Clic droit","mMiddle":"Clic molette","mWheel":"Molette","tStick":"Joystick gauche","tLook":"Côté droit de l'écran","tBtn":"Boutons","tNote":"Déplacez, agrandissez ou masquez les boutons dans l'éditeur de disposition tactile (menu)."},
    es: {"controls":"Controles del juego","back":"Volver","pad":"Mando","kb":"Teclado","mouse":"Ratón","touch":"Táctil","stick":"Stick izquierdo","rstick":"Stick derecho","dpad":"Cruceta","see":"Ver como {n}","other":"Los demás mandos usan el esquema Xbox.","kbn":"Las teclas resaltadas hacen algo en este juego.","none":"No se usa en este juego.","mMove":"Movimiento del ratón","mLeft":"Clic izquierdo","mRight":"Clic derecho","mMiddle":"Clic central","mWheel":"Rueda","tStick":"Stick izquierdo","tLook":"Lado derecho de la pantalla","tBtn":"Botones","tNote":"Mueve, cambia el tamaño u oculta los botones en el editor de disposición táctil (menú)."},
    de: {"controls":"Spielsteuerung","back":"Zurück","pad":"Controller","kb":"Tastatur","mouse":"Maus","touch":"Touch","stick":"Linker Stick","rstick":"Rechter Stick","dpad":"Steuerkreuz","see":"Als {n} anzeigen","other":"Andere Controller nutzen das Xbox-Schema.","kbn":"Markierte Tasten haben in diesem Spiel eine Funktion.","none":"In diesem Spiel nicht verwendet.","mMove":"Mausbewegung","mLeft":"Linksklick","mRight":"Rechtsklick","mMiddle":"Mittelklick","mWheel":"Mausrad","tStick":"Linker Stick","tLook":"Rechte Bildschirmseite","tBtn":"Tasten","tNote":"Tasten verschieben, vergrößern oder ausblenden im Touch-Layout-Editor (Menü)."},
    it: {"controls":"Comandi di gioco","back":"Indietro","pad":"Controller","kb":"Tastiera","mouse":"Mouse","touch":"Tocco","stick":"Levetta sinistra","rstick":"Levetta destra","dpad":"Croce direzionale","see":"Mostra come {n}","other":"Gli altri controller usano il layout Xbox.","kbn":"I tasti evidenziati fanno qualcosa in questo gioco.","none":"Non usato in questo gioco.","mMove":"Movimento del mouse","mLeft":"Clic sinistro","mRight":"Clic destro","mMiddle":"Clic centrale","mWheel":"Rotellina","tStick":"Levetta sinistra","tLook":"Lato destro dello schermo","tBtn":"Pulsanti","tNote":"Sposta, ridimensiona o nascondi i pulsanti nell'editor del layout touch (menu)."},
    pt: {"controls":"Controles do jogo","back":"Voltar","pad":"Controle","kb":"Teclado","mouse":"Mouse","touch":"Toque","stick":"Analógico esquerdo","rstick":"Analógico direito","dpad":"Direcional","see":"Mostrar como {n}","other":"Os outros controles usam o layout do Xbox.","kbn":"As teclas destacadas fazem algo neste jogo.","none":"Não usado neste jogo.","mMove":"Movimento do mouse","mLeft":"Clique esquerdo","mRight":"Clique direito","mMiddle":"Clique do meio","mWheel":"Roda","tStick":"Analógico esquerdo","tLook":"Lado direito da tela","tBtn":"Botões","tNote":"Mova, redimensione ou oculte os botões no editor de layout de toque (menu)."},
    pl: {"controls":"Sterowanie w grze","back":"Wstecz","pad":"Pad","kb":"Klawiatura","mouse":"Mysz","touch":"Dotyk","stick":"Lewa gałka","rstick":"Prawa gałka","dpad":"Krzyżak","see":"Pokaż jako {n}","other":"Inne pady używają układu Xbox.","kbn":"Podświetlone klawisze coś robią w tej grze.","none":"Nieużywane w tej grze.","mMove":"Ruch myszy","mLeft":"Lewy klik","mRight":"Prawy klik","mMiddle":"Środkowy klik","mWheel":"Kółko","tStick":"Lewa gałka","tLook":"Prawa strona ekranu","tBtn":"Przyciski","tNote":"Przesuwaj, zmieniaj rozmiar lub ukrywaj przyciski w edytorze układu dotykowego (menu)."},
    tr: {"controls":"Oyun kontrolleri","back":"Geri","pad":"Kontrolcü","kb":"Klavye","mouse":"Fare","touch":"Dokunma","stick":"Sol çubuk","rstick":"Sağ çubuk","dpad":"Yön tuşları","see":"{n} olarak göster","other":"Diğer kontrolcüler Xbox düzenini kullanır.","kbn":"Vurgulanan tuşlar bu oyunda bir şey yapar.","none":"Bu oyunda kullanılmıyor.","mMove":"Fare hareketi","mLeft":"Sol tık","mRight":"Sağ tık","mMiddle":"Orta tık","mWheel":"Tekerlek","tStick":"Sol çubuk","tLook":"Ekranın sağ tarafı","tBtn":"Düğmeler","tNote":"Düğmeleri dokunmatik yerleşim düzenleyicisinde (menü) taşı, boyutlandır veya gizle."},
  };
  let lang = 'en';
  const tx = (k, v) => { const s = (TX[lang] && TX[lang][k]) || TX.en[k] || k; return v ? s.replace(/\{(\w+)\}/g, (m, n) => (n in v ? v[n] : m)) : s; };
  const words = (x) => (x && typeof x === 'object') ? (x[lang] || x.en || '') : (x || '');
  const NS = 'http://www.w3.org/2000/svg';
  const make = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };

  // ---------- discovery: what the game really reads
  const NAMES = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'view', 'menu', 'lsb', 'rsb', 'dpad', 'dpad', 'dpad', 'dpad', 'home'];
  const LEARN = /[?&]pe-learn=1\b/.test(location.search);
  const SEEN = 'pe-learn:' + location.pathname;
  let seen = null;
  const load = () => { if (!seen) { try { seen = JSON.parse(localStorage.getItem(SEEN)) || {}; } catch (e) { seen = {}; } seen.pad = seen.pad || []; seen.keys = seen.keys || []; seen.mouse = seen.mouse || []; } return seen; };
  function read(o) {
    if (!LEARN || !o) return;
    const s = load(); let list, name;
    if (o.pad != null) { list = s.pad; name = typeof o.pad === 'number' ? NAMES[o.pad] : o.pad; }
    else if (o.key) { list = s.keys; name = o.key; }
    else if (o.mouse) { list = s.mouse; name = o.mouse; }
    if (!name || list.includes(name)) return;
    list.push(name);
    try { localStorage.setItem(SEEN, JSON.stringify(s)); } catch (e) {}
  }
  const learned = () => JSON.parse(JSON.stringify(load()));

  // ---------- the pad drawing (Big Picture ctlPadSvg, with a right-stick line)
  const BODY_XBOX = 'M520 150C560 138 610 146 656 156C702 146 752 138 792 150C850 166 880 230 900 320C918 400 912 470 866 480C830 488 800 450 770 410C750 384 720 376 656 376C592 376 562 384 542 410C512 450 482 488 446 480C400 470 394 400 412 320C432 230 462 166 520 150Z';
  const BODY_PS = 'M500 158C540 146 580 148 600 150L712 150C732 148 772 146 812 158C862 172 890 230 906 300C922 370 940 440 926 482C912 520 870 520 846 488C820 452 796 410 770 392C740 372 700 368 656 368C612 368 572 372 542 392C516 410 492 452 466 488C442 520 400 520 386 482C372 440 390 370 406 300C422 230 450 172 500 158Z';
  function padSvg(ps, pad) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '130 40 1060 540'); s.setAttribute('class', 'pe-ct-pad'); s.setAttribute('role', 'img'); s.setAttribute('aria-label', tx('pad'));
    const add = (p, tag, a, txt) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); if (txt != null) e.textContent = txt; p.append(e); return e; };
    const g0 = add(s, 'g', { class: 'shell' });
    const bx = ps ? [480, 736, 96] : [490, 722, 100];
    add(g0, 'rect', { x: bx[0] + 18, y: 100, width: bx[2] - 36, height: 22, rx: 9, class: 'trig' });
    add(g0, 'rect', { x: bx[1] + 18, y: 100, width: bx[2] - 36, height: 22, rx: 9, class: 'trig' });
    add(g0, 'rect', { x: bx[0], y: 128, width: bx[2], height: 16, rx: 8 });
    add(g0, 'rect', { x: bx[1], y: 128, width: bx[2], height: 16, rx: 8 });
    add(g0, 'path', { d: ps ? BODY_PS : BODY_XBOX });
    const cut = add(s, 'g', { class: 'cut' });
    const stick = (x, y, r) => { add(cut, 'circle', { cx: x, cy: y, r, class: 'k' }); add(cut, 'circle', { cx: x, cy: y, r: r - 12, class: 'f' }); };
    const dpad = (x, y, a, w) => { const hh = w / 2; add(cut, 'path', { class: 'k', d: `M${x - hh} ${y - a}h${w}v${a - hh}h${a - hh}v${w}h${-(a - hh)}v${a - hh}h${-w}v${-(a - hh)}h${-(a - hh)}v${-w}h${a - hh}z` }); };
    const face = (x, y, lbl) => {
      const g = add(cut, 'g', { class: 'face' }); add(g, 'circle', { cx: x, cy: y, r: 14 });
      if (!ps) { add(g, 'text', { x, y: y + 4.5 }, lbl); return; }
      const st = { class: 'sym' };
      if (lbl === 'tri') add(g, 'path', Object.assign({ d: `M${x} ${y - 6}L${x + 6} ${y + 5}L${x - 6} ${y + 5}Z` }, st));
      else if (lbl === 'sq') add(g, 'rect', Object.assign({ x: x - 5, y: y - 5, width: 10, height: 10 }, st));
      else if (lbl === 'ci') add(g, 'circle', Object.assign({ cx: x, cy: y, r: 5.5 }, st));
      else add(g, 'path', Object.assign({ d: `M${x - 5} ${y - 5}L${x + 5} ${y + 5}M${x + 5} ${y - 5}L${x - 5} ${y + 5}` }, st));
    };
    let L;   // [action, side, y of the text, name of the button, [line points from the button]]
    if (ps) {
      dpad(542, 246, 22, 15); stick(612, 330, 30); stick(700, 330, 30);
      add(cut, 'path', { class: 'padp', d: 'M602 152L710 152L704 228C703 236 698 240 690 240L622 240C614 240 609 236 608 228Z' });
      add(cut, 'rect', { class: 'k', x: 584, y: 174, width: 8, height: 18, rx: 4 }); add(cut, 'rect', { class: 'k', x: 720, y: 174, width: 8, height: 18, rx: 4 });
      add(cut, 'circle', { class: 'k', cx: 656, cy: 292, r: 8 });
      face(770, 214, 'tri'); face(738, 246, 'sq'); face(802, 246, 'ci'); face(770, 278, 'x');
      L = [['lt', 'L', 72, 'L2', [[528, 110], [528, 72], [336, 72]]], ['lb', 'L', 136, 'L1', [[528, 136], [336, 136]]],
        ['view', 'L', 183, 'Create', [[588, 183], [336, 183]]], ['dpad', 'L', 246, tx('dpad'), [[542, 246], [336, 246]]], ['stick', 'L', 330, tx('stick'), [[612, 330], [336, 330]]],
        ['rt', 'R', 72, 'R2', [[784, 110], [784, 72], [976, 72]]], ['rb', 'R', 136, 'R1', [[784, 136], [976, 136]]], ['menu', 'R', 183, 'Options', [[724, 183], [976, 183]]],
        ['y', 'R', 236, '△', [[784, 213], [940, 236], [976, 236]]], ['b', 'R', 286, '○', [[816, 246], [940, 286], [976, 286]]],
        ['a', 'R', 336, '✕', [[783, 283], [930, 336], [976, 336]]], ['x', 'R', 386, '□', [[738, 260], [738, 386], [976, 386]]],
        ['rstick', 'R', 436, tx('rstick'), [[700, 330], [700, 436], [976, 436]]]];
    } else {
      stick(566, 236, 34); dpad(614, 312, 24, 16); stick(712, 312, 34);
      add(cut, 'circle', { class: 'k', cx: 656, cy: 206, r: 15 });
      add(cut, 'rect', { class: 'k', x: 613, y: 244, width: 18, height: 11, rx: 5.5 }); add(cut, 'rect', { class: 'k', x: 681, y: 244, width: 18, height: 11, rx: 5.5 });
      face(780, 206, 'Y'); face(750, 236, 'X'); face(810, 236, 'B'); face(780, 266, 'A');
      L = [['lt', 'L', 72, 'LT', [[550, 110], [550, 72], [336, 72]]], ['lb', 'L', 136, 'LB', [[540, 136], [336, 136]]],
        ['view', 'L', 186, '⧉', [[622, 250], [622, 186], [336, 186]]], ['stick', 'L', 236, tx('stick'), [[566, 236], [336, 236]]], ['dpad', 'L', 312, tx('dpad'), [[614, 312], [336, 312]]],
        ['rt', 'R', 72, 'RT', [[762, 110], [762, 72], [976, 72]]], ['rb', 'R', 136, 'RB', [[772, 136], [976, 136]]], ['menu', 'R', 186, '≡', [[690, 250], [690, 186], [976, 186]]],
        ['y', 'R', 236, 'Y', [[794, 206], [940, 236], [976, 236]]], ['b', 'R', 286, 'B', [[824, 236], [940, 286], [976, 286]]],
        ['a', 'R', 336, 'A', [[793, 271], [930, 336], [976, 336]]], ['x', 'R', 386, 'X', [[750, 250], [750, 386], [976, 386]]],
        ['rstick', 'R', 436, tx('rstick'), [[712, 312], [712, 436], [976, 436]]]];
    }
    let drawn = 0;
    for (const [k, side, y, sub, pts] of L) {
      const label = words(pad[k]);
      if (!label) continue;   // the game does nothing with it: not drawn
      drawn++;
      const g = add(s, 'g', { class: 'ln', 'data-k': k });
      add(g, 'path', { d: 'M' + pts.map((p) => p.join(' ')).join('L') });
      add(g, 'circle', { cx: pts[0][0], cy: pts[0][1], r: 3.5 });
      const x0 = side === 'L' ? 330 : 982, an = side === 'L' ? 'end' : 'start';
      // a long word group (over ~18 characters) is cut in two lines at the space nearest the middle: the drawing's margin would clip it
      let lines = [label];
      if (label.length > 18) {
        const sp = [...label].map((ch, i) => (ch === ' ' ? i : -1)).filter((i) => i > 0).sort((p, q) => Math.abs(p - label.length / 2) - Math.abs(q - label.length / 2))[0];
        if (sp !== undefined) lines = [label.slice(0, sp), label.slice(sp + 1)];
      }
      lines.forEach((ln, i) => add(g, 'text', { x: x0, y: y + 5 - (lines.length - 1) * 9 + i * 18, 'text-anchor': an, class: 't' }, ln));
      add(g, 'text', { x: x0, y: y + 26 + (lines.length - 1) * 9, 'text-anchor': an, class: 's' }, sub);
    }
    return drawn ? s : null;
  }

  // ---------- the keyboard: keys by KeyboardEvent.code, written as the player's layout writes them
  const ROWS = [
    ['Escape:1.4', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Backspace:1.6'],
    ['Tab:1.6', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'Enter:1.4'],
    ['CapsLock:1.9', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', ':1.1'],
    ['ShiftLeft:2.3', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'ShiftRight:2.3'],
    ['ControlLeft:1.4', 'AltLeft:1.4', 'Space:7', 'AltRight:1.4', 'ControlRight:1.4'],
  ];
  const FIXED = { Escape: 'Esc', Backspace: '⌫', Tab: 'Tab', Enter: '⏎', CapsLock: 'Caps', ShiftLeft: 'Shift', ShiftRight: 'Shift', ControlLeft: 'Ctrl', ControlRight: 'Ctrl', AltLeft: 'Alt', AltRight: 'Alt',
    Space: '␣', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Semicolon: ';', Comma: ',' };
  const AZERTY = { KeyQ: 'A', KeyW: 'Z', KeyA: 'Q', KeyZ: 'W', KeyM: ',', Semicolon: 'M', Comma: ';' };
  let layout = null;   // KeyboardEvent.code -> what the player's keyboard writes, when the browser says
  try { if (navigator.keyboard && navigator.keyboard.getLayoutMap) navigator.keyboard.getLayoutMap().then((m) => { layout = m; }, () => {}); } catch (e) {}
  const cap = (code) => {
    const m = layout && layout.get && layout.get(code);
    if (m && /^[\p{L}\p{N};,.]$/u.test(m)) return m.toUpperCase();
    if (!layout && /^fr/i.test(navigator.language || '') && AZERTY[code]) return AZERTY[code];
    return FIXED[code] || code.replace(/^(Key|Digit)/, '');
  };
  // printed: true = the game reads the printed letter (e.key), so a `KeyX` entry means the key that PRINTS X on the player's layout
  // (AZERTY: KeyZ lights the key labelled Z, which sits at KeyW); false (default) = the physical key (KeyboardEvent.code).
  function keyboard(keys, printed) {
    const letter = (c) => { const m = /^Key([A-Z])$/.exec(c) && cap(c); return m && /^[A-Z]$/.test(m) ? m : ''; };
    const act = (c) => { const l = printed && letter(c); return words(l ? keys['Key' + l] : keys[c]); };
    const key = (code, w) => {
      const e = make('span', 'pe-ct-key' + (act(code) ? ' on' : ''));
      if (code) { e.append(make('b', '', cap(code))); if (act(code)) e.append(make('small', '', act(code))); }
      if (w) e.style.flexGrow = w;
      return e;
    };
    const wrap = make('div', 'pe-ct-kb'), rows = make('div', 'pe-ct-keys');
    for (const r of ROWS) { const row = make('div', 'pe-ct-krow'); for (const c of r) { const [code, w] = c.split(':'); row.append(key(code, w && +w)); } rows.append(row); }
    const arrows = make('div', 'pe-ct-arrows');
    arrows.append(make('span'), key('ArrowUp'), make('span'), key('ArrowLeft'), key('ArrowDown'), key('ArrowRight'));
    wrap.append(rows, arrows);
    // keys the game uses that this keyboard drawing does not show (F1, numpad, Q on a layout...): listed under it
    const drawn = new Set(ROWS.flat().map((c) => c.split(':')[0]).concat(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']));
    if (printed) { const was = [...drawn]; for (const c of was) if (letter(c)) drawn.delete(c); for (const c of was) { const l = letter(c); if (l) drawn.add('Key' + l); } }
    const extra = Object.keys(keys).filter((c) => !drawn.has(c) && words(keys[c]));
    if (extra.length) { const x = make('div', 'pe-ct-krow pe-ct-extra'); for (const c of extra) x.append(Object.assign(key(c), {})); wrap.append(x); }
    return wrap;
  }

  const list = (rows) => { const d = make('div', 'pe-ct-list'); for (const [a, b] of rows) { const r = make('div'); r.append(make('b', '', a), make('span', '', b)); d.append(r); } return d; };

  function create(o) {
    const A = o.actions || {}, pad = A.pad || {}, keys = A.keys || {}, mouse = A.mouse || {}, touch = A.touch || {};
    const mouseRows = [['mMove', 'move'], ['mLeft', 'left'], ['mRight', 'right'], ['mMiddle', 'middle'], ['mWheel', 'wheel']].filter(([, k]) => words(mouse[k])).map(([n, k]) => [tx(n), words(mouse[k])]);
    const touchRows = [['tStick', 'stick'], ['tLook', 'look'], ['tBtn', 'buttons']].filter(([, k]) => words(touch[k])).map(([n, k]) => [tx(n), words(touch[k])]);
    const has = { pad: Object.keys(pad).some((k) => words(pad[k])), kb: Object.keys(keys).some((k) => words(keys[k])), mouse: mouseRows.length, touch: touchRows.length };
    let panel = null, tab = null, ps = null, raf = 0, body = null;
    const menu = () => document.querySelector('.pe-menu-main') || document.querySelector('#menu .modal');
    const button = (cls, ct, txt) => { const b = make('button', cls, txt); b.type = 'button'; b.dataset.act = 'controls'; b.dataset.ct = ct; return b; };
    // the pad shown by default: PlayStation when that is what is plugged in, else Xbox
    const padIsPs = () => { const p = (navigator.getGamepads ? [...navigator.getGamepads()] : []).find(Boolean); return !!p && /054c|playstation|dualshock|dualsense/i.test(p.id); };
    function paintRows() {
      for (const row of document.querySelectorAll('.pe-ct-open')) {
        const label = make('span', 'pe-ct-label'); label.append(make('span', '', tx('controls')));
        row.replaceChildren(label);
      }
    }
    function lit() {   // a pressed button lights its line while the window is open
      raf = 0;
      if (!panel) return;
      const svg = panel.querySelector('.pe-ct-pad');
      if (svg) {
        const on = new Set();
        for (const p of (navigator.getGamepads ? [...navigator.getGamepads()] : [])) if (p) {
          p.buttons.forEach((b, i) => { if (b.pressed) on.add(NAMES[i]); });
          if (Math.hypot(p.axes[0] || 0, p.axes[1] || 0) > .4) on.add('stick');
          if (Math.hypot(p.axes[2] || 0, p.axes[3] || 0) > .4) on.add('rstick');
        }
        for (const g of svg.querySelectorAll('.ln')) g.classList.toggle('lit', on.has(g.dataset.k));
      }
      raf = requestAnimationFrame(lit);
    }
    function draw() {
      if (!panel) return;
      const head = make('div', 'pe-ct-head'), tabs = make('div', 'pe-ct-tabs');
      head.append(make('h2', '', tx('controls')), button('btn f', 'back', tx('back')));
      tabs.setAttribute('role', 'tablist');
      for (const t of ['pad', 'kb', 'mouse', 'touch']) {
        const b = button('f pe-ct-tab' + (t === tab ? ' on' : ''), 'tab:' + t, tx(t));
        b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(t === tab));
        if (!has[t]) b.classList.add('off');
        tabs.append(b);
      }
      body = make('div', 'pe-ct-body');
      if (!has[tab]) body.append(make('p', 'pe-ct-none', tx('none')));
      else if (tab === 'pad') {
        const svg = padSvg(ps, pad); if (svg) body.append(svg);
        const foot = make('div', 'pe-ct-foot');
        foot.append(make('span', '', tx('other')), button('f pe-ct-swap', 'swap', tx('see', { n: ps ? 'Xbox' : 'PlayStation' }) + ' →'));
        body.append(foot);
      } else if (tab === 'kb') { body.append(make('p', 'pe-ct-hint', tx('kbn')), keyboard(keys, o.printed)); }
      else if (tab === 'mouse') body.append(list(mouseRows));
      else { body.append(list(touchRows), make('p', 'pe-ct-hint', tx('tNote'))); }
      panel.replaceChildren(head, tabs, body);
    }
    function open() {
      const main = menu();
      if (panel || !main) return;
      panel = make('div', 'pe-ct');
      main.append(panel);
      main.classList.add('pe-ct-on');
      tab = ['pad', 'kb', 'mouse', 'touch'].find((t) => has[t]) || 'pad';
      if (ps === null) ps = padIsPs();
      draw();
      if (!raf) raf = requestAnimationFrame(lit);
      if (o.focus) o.focus();
    }
    function close() {
      if (!panel) return false;
      menu().classList.remove('pe-ct-on');
      panel.remove(); panel = null;
      cancelAnimationFrame(raf); raf = 0;
      return true;
    }
    return {
      paint: paintRows, close,
      act(el) {
        const c = el.dataset.ct;
        if (!c) return open();
        if (c === 'back') { close(); if (o.focus) o.focus(); return; }
        if (c === 'swap') ps = !ps;
        else if (c.startsWith('tab:')) tab = c.slice(4);
        draw();
        const again = panel && panel.querySelector('[data-ct="' + c + '"]');
        if (again) again.focus();
      },
    };
  }

  // ---------- the usual wiring of a page (RULE 7): the game's words from controls.json beside the page, the keys and touch rows from the page's own mapping.
  //   const controls = PEControls.forPage({ name, focus, bits: { a: 0x4000, b: 0x2000, ... }, keys: { KeyZ: 0x4000, ... } (or a function returning it, for a table the page defines later),
  //                                         dpadKeys: ['ArrowUp', ...], stickKeys: ['KeyI', ...], rstickKeys?: [...], url?: 'controls.json' });
  //   controls.act(el) / .close() / .paint()      the menu action, Back, and refreshOptions
  //   controls.learnBits(buttons, lx, ly, rx, ry) / .learnKey(code)      the port's input layer, in ?pe-learn=1 (the pad's own button bits, sticks 0..255)
  // controls.json: { "pad": { "a": "Jump", "stick": { "en": "Move", "fr": "Bouger" } }, "keys"?: { "KeyC": "Jump" }, "mouse"?: {...}, "touch"?: {...} }
  // (keys, mouse and touch only for a game that binds its own; a console page's keys come from `keys` above). Without it the window opens with empty tabs (not deliverable).
  function forPage(o) {
    const nameOf = new Map(Object.entries(o.bits).map(([n, b]) => [b, n]));
    let ui = null;
    const build = (c) => {
      const pad = c.pad || {}, keys = {}, w = (n) => pad[n];
      for (const [code, bit] of Object.entries((typeof o.keys === 'function' ? o.keys() : o.keys) || {})) { const n = nameOf.get(bit); if (n && w(n)) keys[code] = w(n); }
      for (const code of o.dpadKeys || []) if (w('dpad')) keys[code] = w('dpad');
      for (const code of o.stickKeys || []) if (w('stick')) keys[code] = w('stick');
      for (const code of o.rstickKeys || []) if (w('rstick')) keys[code] = w('rstick');
      Object.assign(keys, c.keys);   // a game that binds its own keys (PC ports): controls.json names them
      ui = create({ name: o.name, focus: o.focus, printed: o.printed, actions: { pad, keys, mouse: c.mouse || {}, touch: Object.assign({ stick: pad.stick, look: pad.rstick }, c.touch) } });
      ui.paint();
    };
    fetch(o.url || 'controls.json').then((r) => (r.ok ? r.json() : null)).then((c) => build(c || {})).catch(() => build({}));
    return {
      act: (el) => ui && ui.act(el),
      close: () => !!ui && ui.close(),
      paint: () => ui && ui.paint(),
      focus: () => { if (o.focus) o.focus(); },
      learnKey: (code) => read({ key: code }),
      learnBits(buttons, lx, ly, rx, ry) {
        if (!LEARN) return;
        for (const [bit, n] of nameOf) if ((buttons & bit) === bit && n !== 'dpad') read({ pad: n });
        if (o.bits.dpad != null && (buttons & o.bits.dpad)) read({ pad: 'dpad' });
        const far = (v) => Math.abs((v == null ? 128 : v) - 128) > 40;
        if (far(lx) || far(ly)) read({ pad: 'stick' });
        if (far(rx) || far(ry)) read({ pad: 'rstick' });
      },
    };
  }

  window.PEControls = { create, forPage, read, learned, setLang: (l) => { lang = TX[l] ? l : 'en'; }, learning: LEARN };
})();
