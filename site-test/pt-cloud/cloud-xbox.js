// PlayTab cloud save for the PS2 pages (2026-11-09). Added at the end of every game's index.html, after the page's main script,
// by scripts/add_cloud_save.mjs (the delivered pages are minified; this block only uses the page's top-level names:
// TX, t, live, lang, layer, note, storeCard, CARD_DIR, CARD_FILE, CARD_BYTES, layers, setLayer, actions, applyLanguage, params, Module).
//
// 1. One memory card per game. Every game keeps its own card in IndexedDB "/cards/<game folder>"; /memcard (the path the engine
//    opens) becomes a link to it. A game started for the first time gets a copy of the shared card the page used before
//    ("/memcard"), which is never changed or deleted: nothing is lost.
// 2. Cloud copy (PlayTab Premium, 1 save per game). The page never sees the account: it talks to PlayTab's player frame
//    (engine/play.php on the site, offline-core.js in the app), which gives signed Cloudflare R2 addresses. The page sends the
//    gzipped card itself. At start, a newer cloud card from another device makes the page ask which one to use.
//    Outside PlayTab (no answer from the frame), nothing changes.
(() => {
  const need = () => [typeof CARD_FILE, typeof TX, typeof t, typeof live, typeof note, typeof storeCard, typeof layers, typeof setLayer, typeof actions, typeof applyLanguage, typeof params];
  if (typeof Module === 'undefined' || !Array.isArray(Module.preRun) || need().includes('undefined')) { console.warn('cloud save: page too old, not added'); return; }

  // ---- Texts (8 languages, PAGE_DESIGN.md section 8)
  const CLOUD_TX = {
    en: { cloudShort: 'Cloud', cloudNever: 'Not sent yet', cloudPitch: 'Your progress on all your devices', cloudSending: 'sending…', cloudSentShort: 'sent', cloudOne: 'Your save for this game · 1 per game', cloudBack: 'Back',
      cloud: 'Cloud save', cloudPush: 'Send to the cloud now', cloudPull: 'Use the cloud save', cloudLock: 'Premium', cloudAt: 'Sent {d}',
      cloudSent: 'Memory card sent to the cloud.', cloudSame: 'The cloud already has this memory card.', cloudFail: 'The cloud save failed. Your memory card on this device is unchanged.',
      cloudNewer: 'The cloud has a newer save from another device. Use “Send to the cloud now” to replace it.', cloudNone: 'No cloud save for this game yet.',
      cloudTaken: 'Cloud save loaded. The previous memory card is kept on this device.', cloudAskT: 'Your cloud save is newer',
      cloudAskB: 'You played this game on another device. Which memory card do you want to use?', cloudAskInfo: 'Cloud: {cloud} ({dev}) · This device: {here}',
      cloudTake: 'Use the cloud save', cloudKeep: 'Keep this device’s', cloudDev_pc: 'PC app', cloudDev_android: 'phone', cloudDev_web: 'browser' },
    fr: { cloudShort: 'Cloud', cloudNever: 'Pas encore envoyée', cloudPitch: 'Ta partie sur tous tes appareils', cloudSending: 'envoi…', cloudSentShort: 'envoyée', cloudOne: 'Ta sauvegarde de ce jeu · 1 par jeu', cloudBack: 'Retour',
      cloud: 'Sauvegarde cloud', cloudPush: 'Envoyer au cloud maintenant', cloudPull: 'Reprendre la sauvegarde cloud', cloudLock: 'Premium', cloudAt: 'Envoyée {d}',
      cloudSent: 'Carte mémoire envoyée au cloud.', cloudSame: 'Le cloud a déjà cette carte mémoire.', cloudFail: 'La sauvegarde cloud a échoué. Ta carte mémoire sur cet appareil n’a pas changé.',
      cloudNewer: 'Le cloud a une sauvegarde plus récente, faite sur un autre appareil. « Envoyer au cloud maintenant » la remplace.', cloudNone: 'Pas encore de sauvegarde cloud pour ce jeu.',
      cloudTaken: 'Sauvegarde cloud reprise. L’ancienne carte mémoire est gardée sur cet appareil.', cloudAskT: 'Ta sauvegarde cloud est plus récente',
      cloudAskB: 'Tu as joué à ce jeu sur un autre appareil. Quelle carte mémoire veux-tu utiliser ?', cloudAskInfo: 'Cloud : {cloud} ({dev}) · Cet appareil : {here}',
      cloudTake: 'Prendre celle du cloud', cloudKeep: 'Garder celle-ci', cloudDev_pc: 'appli PC', cloudDev_android: 'téléphone', cloudDev_web: 'navigateur' },
    es: { cloudShort: 'Nube', cloudNever: 'Aún no enviada', cloudPitch: 'Tu partida en todos tus dispositivos', cloudSending: 'enviando…', cloudSentShort: 'enviada', cloudOne: 'Tu partida de este juego · 1 por juego', cloudBack: 'Atrás',
      cloud: 'Partida en la nube', cloudPush: 'Enviar a la nube ahora', cloudPull: 'Usar la partida de la nube', cloudLock: 'Premium', cloudAt: 'Enviada {d}',
      cloudSent: 'Memory card enviada a la nube.', cloudSame: 'La nube ya tiene esta memory card.', cloudFail: 'No se pudo guardar en la nube. Tu memory card en este dispositivo no ha cambiado.',
      cloudNewer: 'La nube tiene una partida más reciente de otro dispositivo. «Enviar a la nube ahora» la reemplaza.', cloudNone: 'Todavía no hay partida en la nube para este juego.',
      cloudTaken: 'Partida de la nube cargada. La memory card anterior se guarda en este dispositivo.', cloudAskT: 'Tu partida en la nube es más reciente',
      cloudAskB: 'Has jugado a este juego en otro dispositivo. ¿Qué memory card quieres usar?', cloudAskInfo: 'Nube: {cloud} ({dev}) · Este dispositivo: {here}',
      cloudTake: 'Usar la de la nube', cloudKeep: 'Conservar esta', cloudDev_pc: 'app de PC', cloudDev_android: 'móvil', cloudDev_web: 'navegador' },
    de: { cloudShort: 'Cloud', cloudNever: 'Noch nicht gesendet', cloudPitch: 'Dein Fortschritt auf all deinen Geräten', cloudSending: 'wird gesendet…', cloudSentShort: 'gesendet', cloudOne: 'Dein Spielstand für dieses Spiel · 1 pro Spiel', cloudBack: 'Zurück',
      cloud: 'Cloud-Spielstand', cloudPush: 'Jetzt in die Cloud senden', cloudPull: 'Cloud-Spielstand verwenden', cloudLock: 'Premium', cloudAt: 'Gesendet {d}',
      cloudSent: 'Memory Card in die Cloud gesendet.', cloudSame: 'Die Cloud hat diese Memory Card schon.', cloudFail: 'Cloud-Speichern fehlgeschlagen. Deine Memory Card auf diesem Gerät ist unverändert.',
      cloudNewer: 'In der Cloud liegt ein neuerer Spielstand von einem anderen Gerät. „Jetzt in die Cloud senden“ ersetzt ihn.', cloudNone: 'Noch kein Cloud-Spielstand für dieses Spiel.',
      cloudTaken: 'Cloud-Spielstand geladen. Die vorherige Memory Card bleibt auf diesem Gerät.', cloudAskT: 'Dein Cloud-Spielstand ist neuer',
      cloudAskB: 'Du hast dieses Spiel auf einem anderen Gerät gespielt. Welche Memory Card möchtest du nutzen?', cloudAskInfo: 'Cloud: {cloud} ({dev}) · Dieses Gerät: {here}',
      cloudTake: 'Cloud verwenden', cloudKeep: 'Diese behalten', cloudDev_pc: 'PC-App', cloudDev_android: 'Handy', cloudDev_web: 'Browser' },
    it: { cloudShort: 'Cloud', cloudNever: 'Non ancora inviato', cloudPitch: 'I tuoi progressi su tutti i tuoi dispositivi', cloudSending: 'invio…', cloudSentShort: 'inviato', cloudOne: 'Il tuo salvataggio di questo gioco · 1 per gioco', cloudBack: 'Indietro',
      cloud: 'Salvataggio cloud', cloudPush: 'Invia al cloud ora', cloudPull: 'Usa il salvataggio cloud', cloudLock: 'Premium', cloudAt: 'Inviato {d}',
      cloudSent: 'Memory card inviata al cloud.', cloudSame: 'Il cloud ha già questa memory card.', cloudFail: 'Salvataggio cloud non riuscito. La memory card su questo dispositivo non è cambiata.',
      cloudNewer: 'Nel cloud c’è un salvataggio più recente da un altro dispositivo. «Invia al cloud ora» lo sostituisce.', cloudNone: 'Ancora nessun salvataggio cloud per questo gioco.',
      cloudTaken: 'Salvataggio cloud caricato. La memory card precedente resta su questo dispositivo.', cloudAskT: 'Il tuo salvataggio cloud è più recente',
      cloudAskB: 'Hai giocato a questo gioco su un altro dispositivo. Quale memory card vuoi usare?', cloudAskInfo: 'Cloud: {cloud} ({dev}) · Questo dispositivo: {here}',
      cloudTake: 'Usa quello del cloud', cloudKeep: 'Tieni questo', cloudDev_pc: 'app per PC', cloudDev_android: 'telefono', cloudDev_web: 'browser' },
    pt: { cloudShort: 'Nuvem', cloudNever: 'Ainda não enviado', cloudPitch: 'Seu progresso em todos os seus dispositivos', cloudSending: 'enviando…', cloudSentShort: 'enviado', cloudOne: 'Seu save deste jogo · 1 por jogo', cloudBack: 'Voltar',
      cloud: 'Save na nuvem', cloudPush: 'Enviar para a nuvem agora', cloudPull: 'Usar o save da nuvem', cloudLock: 'Premium', cloudAt: 'Enviado {d}',
      cloudSent: 'Memory card enviado para a nuvem.', cloudSame: 'A nuvem já tem este memory card.', cloudFail: 'Falha ao salvar na nuvem. Seu memory card neste dispositivo não mudou.',
      cloudNewer: 'A nuvem tem um save mais recente de outro dispositivo. “Enviar para a nuvem agora” o substitui.', cloudNone: 'Ainda não há save na nuvem para este jogo.',
      cloudTaken: 'Save da nuvem carregado. O memory card anterior fica guardado neste dispositivo.', cloudAskT: 'Seu save na nuvem é mais recente',
      cloudAskB: 'Você jogou este jogo em outro dispositivo. Qual memory card quer usar?', cloudAskInfo: 'Nuvem: {cloud} ({dev}) · Este dispositivo: {here}',
      cloudTake: 'Usar o da nuvem', cloudKeep: 'Manter este', cloudDev_pc: 'app de PC', cloudDev_android: 'celular', cloudDev_web: 'navegador' },
    pl: { cloudShort: 'Chmura', cloudNever: 'Jeszcze nie wysłano', cloudPitch: 'Twoje postępy na wszystkich urządzeniach', cloudSending: 'wysyłanie…', cloudSentShort: 'wysłano', cloudOne: 'Twój zapis tej gry · 1 na grę', cloudBack: 'Wstecz',
      cloud: 'Zapis w chmurze', cloudPush: 'Wyślij do chmury teraz', cloudPull: 'Użyj zapisu z chmury', cloudLock: 'Premium', cloudAt: 'Wysłano {d}',
      cloudSent: 'Karta pamięci wysłana do chmury.', cloudSame: 'Chmura ma już tę kartę pamięci.', cloudFail: 'Zapis w chmurze nie powiódł się. Karta pamięci na tym urządzeniu się nie zmieniła.',
      cloudNewer: 'W chmurze jest nowszy zapis z innego urządzenia. „Wyślij do chmury teraz” go zastąpi.', cloudNone: 'Ta gra nie ma jeszcze zapisu w chmurze.',
      cloudTaken: 'Wczytano zapis z chmury. Poprzednia karta pamięci zostaje na tym urządzeniu.', cloudAskT: 'Twój zapis w chmurze jest nowszy',
      cloudAskB: 'Grałeś w tę grę na innym urządzeniu. Której karty pamięci chcesz użyć?', cloudAskInfo: 'Chmura: {cloud} ({dev}) · To urządzenie: {here}',
      cloudTake: 'Użyj z chmury', cloudKeep: 'Zostaw tę', cloudDev_pc: 'aplikacja na PC', cloudDev_android: 'telefon', cloudDev_web: 'przeglądarka' },
    tr: { cloudShort: 'Bulut', cloudNever: 'Henüz gönderilmedi', cloudPitch: 'İlerlemen tüm cihazlarında', cloudSending: 'gönderiliyor…', cloudSentShort: 'gönderildi', cloudOne: 'Bu oyunun kaydı · oyun başına 1', cloudBack: 'Geri',
      cloud: 'Bulut kaydı', cloudPush: 'Şimdi buluta gönder', cloudPull: 'Bulut kaydını kullan', cloudLock: 'Premium', cloudAt: 'Gönderildi: {d}',
      cloudSent: 'Hafıza kartı buluta gönderildi.', cloudSame: 'Bu hafıza kartı bulutta zaten var.', cloudFail: 'Bulut kaydı başarısız oldu. Bu cihazdaki hafıza kartın değişmedi.',
      cloudNewer: 'Bulutta başka bir cihazdan daha yeni bir kayıt var. “Şimdi buluta gönder” onun yerine geçer.', cloudNone: 'Bu oyun için henüz bulut kaydı yok.',
      cloudTaken: 'Bulut kaydı yüklendi. Önceki hafıza kartı bu cihazda saklanıyor.', cloudAskT: 'Bulut kaydın daha yeni',
      cloudAskB: 'Bu oyunu başka bir cihazda oynadın. Hangi hafıza kartını kullanmak istiyorsun?', cloudAskInfo: 'Bulut: {cloud} ({dev}) · Bu cihaz: {here}',
      cloudTake: 'Buluttakini kullan', cloudKeep: 'Bunu koru', cloudDev_pc: 'PC uygulaması', cloudDev_android: 'telefon', cloudDev_web: 'tarayıcı' },
  };
  for (const l of Object.keys(CLOUD_TX)) if (TX[l]) Object.assign(TX[l], CLOUD_TX[l]);

  // ---- The saves package: a ZIP of the game's own save files, kept by the page (saveDb, SAVE_KEY: one per page folder)
  let localRec = null;   // { zip, t }: this device's package
  const BACKUP_KEY = SAVE_KEY + '#before-cloud';
  const readCard = () => (localRec && localRec.zip ? localRec.zip : null);
  const cardTime = () => (localRec ? localRec.t || 0 : 0);
  const loadLocal = async () => { try { localRec = (await saveDb('readonly', (s) => s.get(SAVE_KEY))) || null; } catch (e) { localRec = null; } };
  // Before Play is enabled: this device's package is read, then the cloud is asked (the game starts on what is stored then)
  if (!Module.noCard) Module.preRun.unshift(() => {
    Module.addRunDependency('cloud');
    loadLocal().then(() => cloudStart(() => Module.removeRunDependency('cloud')));
  });

  // ---- Cloud (PlayTab Premium)
  const FRAME = window.parent !== window ? window.parent : null;
  const FRAME_OK = (o) => o === 'https://bigpicture.playtab.fun' || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o);
  const cloud = { on: false, login: false, premium: false, save: null, url: null, sha: '', force: false, busy: false, timer: 0, last: 0 };
  const waiting = new Map();
  addEventListener('message', (e) => {
    const d = e.data;
    if (!FRAME || e.source !== FRAME || !FRAME_OK(e.origin) || !d || typeof d.pt !== 'string' || !d.pt.startsWith('cloud-')) return;
    const w = waiting.get(d.pt);
    if (w) { waiting.delete(d.pt); w(d); }
  });
  const ask = (msg, answer, ms) => new Promise((done) => {
    if (!FRAME) return done(null);
    waiting.set(answer, done);
    try { FRAME.postMessage(msg, '*'); } catch (e) { waiting.delete(answer); return done(null); }
    setTimeout(() => { if (waiting.get(answer) === done) { waiting.delete(answer); done(null); } }, ms || 10000);
  });
  const openPremium = () => { try { FRAME && FRAME.postMessage({ pt: 'cloud-premium' }, '*'); } catch (e) {} };
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const sha = async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes));
  const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
  const when = (ms) => { try { return ms ? new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' }) : '—'; } catch (e) { return '—'; } };

  // Window "Your cloud save is newer" (PAGE_DESIGN.md 4.5 window, same as #halt)
  const box = document.createElement('div');
  box.id = 'cloud-ask';
  box.className = 'modal-wrap';
  box.hidden = true;
  box.setAttribute('role', 'alertdialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'cloud-ask-title');
  box.innerHTML = '<div class="modal"><h2 id="cloud-ask-title" data-tx="cloudAskT"></h2><p data-tx="cloudAskB"></p><p class="small num" id="cloud-ask-info"></p>'
    + '<div class="list"><button class="btn is-primary f" type="button" data-act="cloud-take" data-tx="cloudTake"></button>'
    + '<button class="btn f" type="button" data-act="cloud-keep" data-tx="cloudKeep"></button></div></div>';
  document.body.append(box);
  layers.cloud = box;
  applyLanguage();

  const ui = cloudUi({
    cloud, t, lang: () => lang, hostOnly: true, pushAct: 'cloud-push', pullAct: 'cloud-pull', openPremium,
    menuBtn: document.getElementById('menu-button'), menu: document.getElementById('menu'), resume: document.querySelector('#menu [data-act="resume"]'),
    menuOpen: () => layer === 'menu', openMenu: () => openMenu(), setFocus: (el) => setFocus(el), act: (name, fn) => { actions[name] = fn; },
  });
  const paint = () => ui.paint();
  // B / Escape in the Cloud window goes back to the menu's list; a language change redraws the cloud texts
  const back0 = back;
  back = function () { if (layer === 'menu' && ui.close()) return; return back0.apply(this, arguments); };
  const lang0 = applyLanguage;
  applyLanguage = function () { const r = lang0.apply(this, arguments); paint(); return r; };

  async function take(reload) {
    try {
      const r = await fetch(cloud.url);
      if (!r.ok) throw new Error('get ' + r.status);
      const raw = await pipe(new Uint8Array(await r.arrayBuffer()), new DecompressionStream('gzip'));
      if (raw.length > 8000000 || raw[0] !== 0x50 || raw[1] !== 0x4B) throw new Error('format');
      const old = readCard();
      if (old) await saveDb('readwrite', (s) => s.put({ zip: old, t: cardTime() }, BACKUP_KEY));   // the device's saves are kept, never thrown away
      saveLocked = !!Module.running;   // a running game's saves no longer replace it (the page restarts)
      localRec = { zip: raw, t: (cloud.save && cloud.save.t) || Date.now() };
      await saveDb('readwrite', (s) => s.put(localRec, SAVE_KEY));
      cloud.sha = (cloud.save && cloud.save.sha) || await sha(raw);
      note(t('cloudTaken'));
      if (reload) setTimeout(() => location.reload(), 600);
      return true;
    } catch (e) {
      console.warn('cloud save: could not take the cloud card', e);
      note(t('cloudFail'));
      return false;
    }
  }
  let decide = null;
  function askPlayer(done) {
    document.getElementById('cloud-ask-info').textContent = t('cloudAskInfo', { cloud: when(cloud.save.t), dev: t('cloudDev_' + (cloud.save.dev || 'web')), here: when(cardTime()) });
    const back = layer;
    decide = async (useCloud) => {
      decide = null;
      if (useCloud) await take(false); else cloud.force = true;   // kept: it replaces the cloud copy at the next send
      setLayer(back);
      done();
    };
    setLayer('cloud');
  }
  actions['cloud-take'] = () => { if (decide) decide(true); };
  actions['cloud-keep'] = () => { if (decide) decide(false); };

  // At start (inside the page's run dependencies, before Play is enabled)
  function cloudStart(done) {
    if (!FRAME) return done();
    ask({ pt: 'cloud-hello' }, 'cloud-state', 5000).then(async (r) => {
      try {
        cloud.login = !!(r && r.login);
        if (!r || !r.on) { paint(); return done(); }
        cloud.on = true; cloud.premium = !!r.premium; cloud.save = r.save && r.save.kind === 'xbox' ? r.save : null;
        if (r.save && r.save.kind !== 'xbox') cloud.force = true;   // the other console's save does not hold this page's sends back as "newer"
        cloud.url = r.url || null;
        paint();
        const local = readCard();
        const here = local ? await sha(local) : '';
        cloud.sha = cloud.save ? cloud.save.sha || '' : '';
        if (!cloud.save || !cloud.url || (here && here === cloud.sha)) return done();
        if (!local || params.get('cloud') === 'take') { await take(false); return done(); }
        if ((cloud.save.t || 0) > cardTime()) return askPlayer(done);   // newer on another device: the player chooses
        done();   // this device is newer: it goes to the cloud at the next send
      } catch (e) { console.warn('cloud save:', e); done(); }
    });
  }

  async function push(force, manual) {
    if (!cloud.on || !cloud.premium) { if (manual) ui.buy(); return; }
    if (cloud.busy) return;
    const bytes = readCard();
    if (!bytes) { if (manual) note(t('cardEmpty')); return; }
    cloud.busy = true;
    paint();
    try {
      const sum = await sha(bytes);
      if (sum === cloud.sha && !force) { if (manual) note(t('cloudSame')); return; }
      const body = await pipe(bytes, new CompressionStream('gzip'));
      const u = await ask({ pt: 'cloud-put', size: body.length }, 'cloud-put-url');
      if (!u || !u.ok || !u.url) throw new Error((u && u.err) || 'no address');
      const put = await fetch(u.url, { method: 'PUT', body });
      if (!put.ok) throw new Error('put ' + put.status);
      const a = await ask({ pt: 'cloud-done', t: cardTime() || Date.now(), sha: sum, kind: 'xbox', force: !!(force || cloud.force) }, 'cloud-ack', 15000);
      if (a && a.ok) {
        cloud.sha = sum; cloud.force = false; cloud.save = a.save || cloud.save;
        if (manual) note(t('cloudSent')); else ui.sent();
      } else if (a && a.err === 'newer') note(t('cloudNewer'));
      else throw new Error((a && a.err) || 'no answer');
    } catch (e) {
      console.warn('cloud save:', e);
      if (manual) note(t('cloudFail'));
    } finally { cloud.busy = false; paint(); }
  }
  // After each card write by the game: sent 20 s later, at most once a minute; at once when the page is hidden
  function soon() {
    if (!cloud.on || !cloud.premium) return;
    clearTimeout(cloud.timer);
    cloud.timer = setTimeout(() => { cloud.timer = 0; cloud.last = Date.now(); push(false, false); }, Math.max(20000, 60000 - (Date.now() - cloud.last)));
  }
  addEventListener('visibilitychange', () => {
    if (document.hidden && cloud.timer) { clearTimeout(cloud.timer); cloud.timer = 0; cloud.last = Date.now(); push(false, false); }
  });
  // the page stored a new package (the game wrote a save)
  Module.xboxSaved = (rec) => { localRec = rec; soon(); };

  async function pull() {
    if (!cloud.on) { ui.buy(); return; }
    const r = await ask({ pt: 'cloud-hello' }, 'cloud-state', 5000);
    if (!r || !r.save || r.save.kind !== 'xbox' || !r.url) { note(t('cloudNone')); return; }
    cloud.save = r.save; cloud.url = r.url;
    const local = readCard();
    if (local && r.save.sha && (await sha(local)) === r.save.sha) { note(t('cloudSame')); return; }
    // Choosing the row is the confirmation (no confirm(), PAGE_DESIGN.md 5.4.2); the page restarts on the cloud card
    if (await take(false)) setTimeout(() => location.reload(), 600);
  }
  // ---- Cloud button under ☰ + "Cloud save" row right under Resume + Cloud window (2026-11-10, maquettes/menu-ps2-cloud, variant C).
  // Same code in the PS2 and PSP pages; o = what the page gives (texts, focus, menu, actions…).
  // Premium: gold button (+ breathing gold halo, like the site's cloud badge); it widens on hover and while / 3 s after a send
  // ("Cloud · sent"), even with a pad. The button and the row open the Cloud window (status, send now, use the cloud save, back).
  // No Premium (or signed out): same places with the Premium badge; a click opens Big Picture's Premium page in a new tab
  // (in PlayTab's Android app, or when the browser blocks the tab, e.g. with a pad: PlayTab's own Premium screen).
  function cloudUi(o) {
    var C = o.cloud;
    var IC = {
      cloud: '<path d="M7 18.5h10.5a4 4 0 0 0 .6-8 6 6 0 0 0-11.6 1.6A3.3 3.3 0 0 0 7 18.5z"/>',
      up: '<path d="M7 18.5h10.5a4 4 0 0 0 .6-8 6 6 0 0 0-11.6 1.6A3.3 3.3 0 0 0 7 18.5z"/><path d="M12 16v-5m-2.2 2 2.2-2.2 2.2 2.2"/>',
      down: '<path d="M7 18.5h10.5a4 4 0 0 0 .6-8 6 6 0 0 0-11.6 1.6A3.3 3.3 0 0 0 7 18.5z"/><path d="M12 10.5v5m-2.2-2 2.2 2.2 2.2-2.2"/>',
      star: '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z"/>',
      tab: '<path d="M14 4h6v6M20 4l-8.5 8.5M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
      check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>'
    };
    var ic = function (k) { return '<svg class="ptc-i" viewBox="0 0 24 24" aria-hidden="true">' + IC[k] + '</svg>'; };
    var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    var t = o.t, host = o.hostOnly ? ' host-only' : '';
    var GOLD = 'background:linear-gradient(135deg,#fff0b8 0%,#ffd36b 40%,#e9a93a 70%,#ffe39a 100%);color:#241a00';
    var HALO = 'filter:drop-shadow(0 0 var(--ptc-g) rgba(255,200,70,.55));animation:ptc-halo 2.8s ease-in-out infinite';
    var css = document.createElement('style');
    css.textContent = '@property --ptc-g{syntax:"<length>";inherits:false;initial-value:0px}'
      + '@keyframes ptc-halo{0%,100%{--ptc-g:.25rem}50%{--ptc-g:.9rem}}@keyframes ptc-spin{to{transform:rotate(360deg)}}'
      + '.ptc-i{width:1em;height:1em;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round;flex:none}'
      // Button under ☰ (same left edge, same height, 0.8rem below it); hidden like ☰: idle mouse, keyboard, pad (except while it reports a send)
      + '.ptc-btn{position:fixed;z-index:4;top:calc(6rem + env(safe-area-inset-top));left:calc(1.2rem + env(safe-area-inset-left));display:inline-flex;align-items:center;justify-content:center;gap:.7rem;'
      + 'height:4rem;min-width:4rem;padding:0;margin:0;border-radius:.8rem;border:.07rem solid rgba(255,240,190,.8);font:inherit;font-size:1.9rem;line-height:1;white-space:nowrap;cursor:pointer;'
      + 'transition:opacity .4s,transform var(--t) var(--spring),box-shadow var(--t);' + GOLD + ';' + HALO + '}'
      + '.ptc-btn.ptc-off{display:none}.ptc-btn.idle:not(.show),html[data-input=pad] .ptc-btn:not(.show),html[data-input=key] .ptc-btn:not(.show){opacity:0;pointer-events:none}'
      + 'html[data-input=mouse] .ptc-btn:hover{transform:scale(1.06);box-shadow:0 0 0 .25rem var(--fg),0 0 0 .55rem rgba(var(--acc-rgb),.35)}'
      + '.ptc-btn.is-lock{padding:0 .75rem;background:rgba(9,11,10,.6);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);color:var(--fg);border-color:rgba(255,211,107,.55)}'
      + '.ptc-btn.is-lock>.ptc-i{color:#ffd36b}'
      + '.ptc-bl{display:none;align-items:center;gap:.6rem;font-size:1.15rem;font-weight:700}.ptc-bl small{font:500 1rem var(--mono);opacity:.75}'
      + '.ptc-btn.show,html[data-input=mouse] .ptc-btn:hover{padding:0 1.05rem}'
      + '.ptc-btn.show .ptc-bl,html[data-input=mouse] .ptc-btn:hover .ptc-bl{display:inline-flex}'
      + '.ptc-star{display:none;place-items:center;width:1.7rem;height:1.7rem;border-radius:.4rem;font-size:1rem;' + GOLD + '}.ptc-star .ptc-i{stroke-width:2.4}'
      + '.ptc-btn.is-lock:not(.show) .ptc-star{display:inline-grid}html[data-input=mouse] .ptc-btn.is-lock:hover .ptc-star{display:none}'
      + '.ptc-ring{display:inline-block;width:1.4rem;height:1.4rem;border-radius:50%;border:.2rem solid rgba(36,26,0,.25);border-top-color:#241a00;animation:ptc-spin .9s linear infinite}'
      + '.row .ptc-ring{border-color:rgba(236,242,238,.18);border-top-color:#ffd36b}'
      // Premium badge (gold, like the site)
      + '.ptc-pb{display:inline-flex;align-items:center;gap:.25rem;height:1.6rem;padding:0 .5rem;border-radius:.4rem;font:800 .8rem/1 var(--body);letter-spacing:.06em;text-transform:uppercase;white-space:nowrap;' + GOLD + ';' + HALO + '}'
      + '.ptc-pb .ptc-i{font-size:.9rem;stroke-width:2.4}'
      // Menu list: nothing shrinks when it is longer than the screen (it scrolls; Resume kept its height)
      // (PS2 list = grid: rows at their content's height, else a row on 2 lines overlaps the next one on phones)
      + '.modal .scroll>*{flex-shrink:0}.modal .list{grid-auto-rows:max-content}'
      // Row under Resume
      + '.ptc-row,.ptc-act{grid-template-columns:auto minmax(0,1fr) auto!important}.ptc-row{border-color:rgba(255,211,107,.55)!important}'
      + '.ptc-ri{display:grid;place-items:center;width:2.6rem;height:2.6rem;border-radius:.6rem;font-size:1.4rem;' + GOLD + ';' + HALO + '}'
      + '.ptc-row.is-lock .ptc-ri{background:rgba(255,211,107,.12);color:#ffd36b;filter:none;animation:none}'
      + '.ptc-rt{display:grid;min-width:0;color:var(--fg)}.ptc-rt small{font-size:1.02rem;line-height:1.35;color:var(--muted)}.ptc-rt small b{color:var(--accent);font-weight:650}'
      + '.ptc-re{display:inline-flex;align-items:center;gap:.7rem;color:var(--dim);font-size:1.4rem}.ptc-chev{font-size:1.8rem;line-height:1}'
      // Cloud window (inside the menu box)
      + '.ptc-view{display:flex;flex-direction:column;gap:1.3rem;min-height:0}.ptc-view h2{margin:0;font-size:2.1rem;font-weight:850;line-height:1.15}'
      + '.ptc-vs{display:flex;flex-direction:column;gap:.7rem;min-height:0;overflow:hidden auto;overscroll-behavior:contain;scrollbar-width:thin;padding:.8rem 1rem;margin:-.8rem -1rem}'
      + '.ptc-card{display:grid;grid-template-columns:auto minmax(0,1fr);gap:1.2rem;align-items:center;padding:1.2rem;border-radius:1rem;background:var(--card);border:.07rem solid var(--line)}'
      + '.ptc-card .ptc-ri{width:4.4rem;height:4.4rem;border-radius:1rem;font-size:2.3rem}.ptc-card p{margin:0;font-size:1.1rem;line-height:1.4;color:var(--muted)}'
      + '.ptc-card p b{display:block;font-size:1.35rem;color:var(--fg)}.ptc-card p em{font-style:normal;color:var(--accent)}'
      + '.ptc-act>.ptc-i{font-size:1.6rem;color:#ffd36b}.ptc-act>span:nth-child(2){min-width:0;text-align:start}.ptc-back{width:100%}.ptc-view .ptc-back.is-f,html[data-input=mouse] .ptc-view .ptc-back.btn:not(:disabled):hover{transform:scale(1.015);box-shadow:0 0 0 .2rem var(--fg),0 0 0 .45rem rgba(var(--acc-rgb),.3)}'
      // Phones (portrait): the badge goes under the row's text
      + '@media (max-width:600px){.ptc-row{grid-template-columns:auto minmax(0,1fr)!important}.ptc-row .ptc-re{grid-column:2;justify-self:start}.ptc-row:not(.is-lock) .ptc-re{display:none}'
      + '.ptc-act{grid-template-columns:auto minmax(0,1fr)!important}.ptc-act .ptc-re{grid-column:2;justify-self:start}.ptc-act .ptc-re:empty{display:none}}'
      + '@media (prefers-reduced-motion:reduce){.ptc-btn,.ptc-pb,.ptc-ri{animation:none;--ptc-g:.4rem}}';
    document.head.append(css);

    var btn = document.createElement('button');
    btn.id = 'cloud-button';
    btn.type = 'button';
    btn.className = 'ptc-btn' + host;
    btn.dataset.act = 'cloud-btn';
    btn.hidden = true;
    btn.innerHTML = ic('cloud') + '<span class="ptc-bl"></span><span class="ptc-star">' + ic('star') + '</span>';
    o.menuBtn.after(btn);
    var bl = btn.querySelector('.ptc-bl');

    var row = document.createElement('button');
    row.type = 'button';
    row.className = 'row f ptc-row' + host;
    row.dataset.act = 'cloud-open';
    row.hidden = true;
    row.innerHTML = '<span class="ptc-ri">' + ic('cloud') + '</span><span class="ptc-rt"><span></span><small></small></span><span class="ptc-re"></span>';
    o.resume.after(row);
    var rn = row.querySelector('.ptc-rt span'), rs = row.querySelector('.ptc-rt small'), re = row.querySelector('.ptc-re');

    var modal = o.menu.querySelector('.modal');
    var view = document.createElement('div');
    view.id = 'cloud-view';
    view.className = 'ptc-view';
    view.hidden = true;
    view.innerHTML = '<div><p class="eyebrow"></p><h2></h2></div><div class="ptc-vs">'
      + '<div class="ptc-card"><span class="ptc-ri">' + ic('cloud') + '</span><p><b></b><span></span></p></div>'
      + '<button class="row f ptc-act" type="button" data-act="' + o.pushAct + '">' + ic('up') + '<span></span><span class="ptc-re"></span></button>'
      + '<button class="row f ptc-act" type="button" data-act="' + o.pullAct + '">' + ic('down') + '<span></span><span class="ptc-re"></span></button>'
      + '<button class="btn f ptc-back" type="button" data-act="cloud-back"></button></div>';
    modal.append(view);
    var vg = view.querySelector('.eyebrow'), vh = view.querySelector('h2'), c1 = view.querySelector('.ptc-card b'), c2 = view.querySelector('.ptc-card p span');
    var acts = view.querySelectorAll('.ptc-act'), back = view.querySelector('.ptc-back');

    var flash = false, flashTimer = 0;
    var locked = function () { return !C.on || !C.premium; };
    var short = function (ms) {
      try {
        var d = new Date(ms);
        return d.toLocaleString(o.lang(), d.toDateString() === new Date().toDateString() ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      } catch (e) { return ''; }
    };
    var badge = function () { return '<span class="ptc-pb">' + ic('star') + esc(t('cloudLock')) + '</span>'; };
    // Touch controls of the page (PS2: .controls, PSP: #touch): on a very low landscape screen the button would sit on the d-pad;
    // it is then left out (the cloud stays in the menu, right under Resume)
    var PADS = '.controls .ctl, .controls .dpad > *, .controls .stick, #touch .key, #touch .dpad > *, #touch .stick';
    function clash() {
      var r = btn.getBoundingClientRect();
      if (!r.height) return false;
      return [].some.call(document.querySelectorAll(PADS), function (el) {
        var q = el.getBoundingClientRect();
        return q.width && q.left < r.left + r.height && q.right > r.left && q.top < r.bottom && q.bottom > r.top;
      });
    }
    function sync() {
      btn.hidden = o.menuBtn.hidden || !(C.on || C.login);
      btn.classList.toggle('idle', o.menuBtn.classList.contains('idle'));
      btn.classList.remove('ptc-off');
      if (!btn.hidden && clash()) btn.classList.add('ptc-off');
    }
    new MutationObserver(sync).observe(o.menuBtn, { attributes: true, attributeFilter: ['hidden', 'class'] });
    // Screen turned or resized: checked again once the page has laid out its controls
    var later = function () { setTimeout(sync, 150); setTimeout(sync, 700); };
    addEventListener('resize', later);
    if (window.ResizeObserver) new ResizeObserver(later).observe(document.documentElement);

    function paint() {
      var lock = locked(), sent = C.save && C.save.at ? C.save.at * 1000 : 0;
      var state = C.busy ? esc(t('cloudSending')) : sent ? '<b>' + esc(t('cloudAt', { d: short(sent) })) + '</b>' : esc(t('cloudNever'));
      row.hidden = !(C.on || C.login);
      sync();
      row.classList.toggle('is-lock', lock);
      rn.textContent = t('cloud');
      rs.innerHTML = lock ? esc(t('cloudPitch')) : state;
      re.innerHTML = lock ? badge() + ic('tab') : C.busy ? '<i class="ptc-ring"></i>' : '<span class="ptc-chev">›</span>';
      btn.classList.toggle('is-lock', lock);
      btn.classList.toggle('show', !lock && (C.busy || flash));
      btn.setAttribute('aria-label', t('cloud') + (lock ? ' · ' + t('cloudLock') : ''));
      bl.innerHTML = lock ? '<span>' + esc(t('cloudShort')) + '</span>' + badge() + ic('tab')
        : flash ? '<span>' + esc(t('cloudShort') + ' · ' + t('cloudSentShort')) + '</span>' + ic('check')
          : C.busy ? '<span>' + esc(t('cloudShort')) + '</span><small>' + esc(t('cloudSending')) + '</small><i class="ptc-ring"></i>'
            : '<span>' + esc(t('cloudShort')) + '</span><small>' + esc(sent ? short(sent) : t('cloudNever')) + '</small>';
      vh.textContent = t('cloud');
      c1.textContent = t('cloudOne');
      c2.innerHTML = lock ? esc(t('cloudPitch')) : C.busy ? esc(t('cloudSending')) : sent ? '<em>' + esc(t('cloudAt', { d: short(sent) })) + '</em>' : esc(t('cloudNever'));
      acts[0].children[1].textContent = t('cloudPush');
      acts[0].children[2].innerHTML = lock ? badge() + ic('tab') : C.busy ? '<i class="ptc-ring"></i>' : '';
      acts[1].children[1].textContent = t('cloudPull');
      back.textContent = t('cloudBack');
    }

    // Big Picture's Premium page in a new tab (page language; English has no prefix)
    function buy() {
      var l = o.lang(), url = 'https://bigpicture.playtab.fun' + (['fr', 'es', 'de', 'it', 'pt', 'pl', 'tr'].indexOf(l) >= 0 ? '/' + l : '') + '/settings?s=premium';
      if (/; wv\)/.test(navigator.userAgent)) { o.openPremium(); return; }   // Android app: no tabs, PlayTab's Premium screen
      var w = null;
      try { w = window.open(url, '_blank'); } catch (e) {}
      if (w) { try { w.opener = null; } catch (e) {} } else o.openPremium();
    }
    var hidden = [];
    function openView() {
      if (!o.menuOpen()) o.openMenu();
      if (!o.menuOpen() || !view.hidden) return;
      var title = modal.querySelector('.eyebrow');
      vg.textContent = title && title !== vg ? title.textContent : '';
      hidden = [].filter.call(modal.children, function (el) { return el !== view && !el.hidden; });
      hidden.forEach(function (el) { el.hidden = true; });
      view.hidden = false;
      paint();
      o.setFocus(acts[0]);
    }
    function closeView(focusRow) {
      if (view.hidden) return false;
      view.hidden = true;
      hidden.forEach(function (el) { el.hidden = false; });
      hidden = [];
      if (focusRow) o.setFocus(row);
      return true;
    }
    // The menu closes (Resume, B): next time it opens on its list
    new MutationObserver(function () { if (o.menu.hidden) closeView(false); }).observe(o.menu, { attributes: true, attributeFilter: ['hidden'] });
    var go = function () { if (locked() && !(C.on && C.save)) buy(); else openView(); };   // an old save stays usable after Premium ends
    o.act('cloud-btn', go);
    o.act('cloud-open', go);
    o.act('cloud-back', function () { closeView(true); });
    return {
      paint: paint, buy: buy, close: function () { return closeView(true); },
      sent: function () {   // an automatic send went through: "Cloud · sent" for 3 s
        flash = true; paint();
        clearTimeout(flashTimer);
        flashTimer = setTimeout(function () { flash = false; paint(); }, 3000);
      }
    };
  }

  actions['cloud-push'] = () => push(true, true);
  actions['cloud-pull'] = () => pull();
})();

/*pt-rescue*/
// PlayTab save rescue (2026-11-18): installs /rescue/sw.js, a service worker whose scope is /rescue/ ONLY. It keeps the
// rescue page (ps2.playtab.fun/rescue/) available offline so players can export their saves if the site ever stops
// answering. It never controls this game page, reads nothing here and changes nothing. Separate block: safe to remove.
(function () {
  try {
    if (location.hostname !== 'ps2.playtab.fun' || !('serviceWorker' in navigator)) return;
    var go = function () { setTimeout(function () { navigator.serviceWorker.register('/rescue/sw.js', { scope: '/rescue/' }).catch(function () {}); }, 20000); };
    if (document.readyState === 'complete') go(); else addEventListener('load', go);
  } catch (e) {}
})();
/*pt-rescue*/
