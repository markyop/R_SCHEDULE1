// What every port page owes its player, shared by all consoles (docs/10 RULES 2 to 4): the loading pill in play, the boot
// window's error in red, the page's logs with their export, and the black box that survives a killed tab. Load it first
// in <head>, right after pe_focus.js (it keeps the console from the first line), with pe_page.css.
//
//   PEPage.setLang(lang)                 from the page's language switch
//   PEPage.text(key, vars)               its texts, 8 languages (data modes, touch layout, boot details, logs...)
//   PEPage.touchStrings()                the strings of PETouch's layout editor
//   PEPage.logs({ id, game, header(), state() })
//       id: file name and storage key; header() -> lines for the top of the file; state() -> { layer, frames, fps, mem }
//   PEPage.exportLogs()                  a file; iPhone / iPad: the share sheet, else the text on screen with Copy
//   PEPage.clean(text)                   the same text without any address or path (RULE 2)
//   PEPage.lastError                     { text, at } of the last console.error / uncaught error
//   PEPage.bootError(ui, text, { fatal, label })   in place of the boot bars (ui: PEBoot.boot's controller); '' removes it.
//       Its buttons carry data-act="export-logs" and data-act="reload": the page's own actions.
//   PEPage.pill({ off(), data(), compiling(), waitMs() })   in play, at the top (RULE 3), from real counters only:
//       off() true in a menu / boot / pause; data() -> { got, total } bytes of the batch being downloaded, or null;
//       compiling() -> pipelines being built; waitMs() -> total ms the game has spent waiting on disc data
//   PEPage.launchMenu()                  the menu opened on the launch page: its button, the few rows that serve before Play; set(on), on, leave()
//   PEPage.floatButton(el, name)         the player drags it anywhere (finger, pen, mouse); #menu-button and #cloud-button get it by
//       themselves, a port calls it for its other buttons over the game
//   PEPage.storage({ name, stores, state()?, keep()?, focus() }) -> { paint(), act(el), close() }   the Storage row and its window:
//       the games this site keeps here with their sizes and Delete, what this game needs and how much must be freed (docs/10)
//   PEPage.HANDHELD, PEPage.APPLE_MOBILE
(function () {
  'use strict';
  const TX = {
    en: {"menuClose":"Close the menu","menuLeave":"Leave the game","stOther":"Other game {n}","stCount":"Games: {n}","storage":"Storage","stUsedS":"{used} used","stKept":"On this device ({need})","stLoading":"Downloading ({need})","stBlocked":"This browser refuses to keep the game (private window, or site data blocked). Deleting other games will not help: open it in a normal window, or try again.","stBlockedS":"Refused by the browser","stShort":"This game needs {need} and only {free} is free: free up {lack} to keep it on this device. Until then it is downloaded again at each visit.","stShortS":"Free up {lack} ({need} needed)","stRoom":"This game needs {need} and {free} is free: there is room to keep it on this device.","stRoomS":"Not kept yet ({need} needed)","stUsed":"{used} used · {free} free","stKeep":"Keep this game ({need})","stWorking":"Please wait…","stKeepNo":"The browser did not keep the game. Free up more space, then try again.","stDelete":"Delete","stSure":"Delete {size}?","stPlaying":"Playing","stRest":"Saves and other data","stReading":"Reading the storage…","stNone":"No game is stored here.","stBusy":"This data is in use: close the game in the other tabs, then try again.","stNote":"Saves are never deleted here. A deleted game is downloaded again the next time you play it.","stBack":"Back","exportLogs":"Export the logs","logsCopy":"Copy","logsCopied":"Copied","logsClose":"Close","bootStuck":"No progress for {s} s. Export the logs (menu) and send them to support.","reload":"Reload","lpLoad":"Loading data","lpData":"Game data","lpDataD":"{p} % · {mb} MB left","lpGfx":"Compiling shaders","lpGfxD":"{n} left","gameData":"Game data","dataStream":"Download as you play","dataAll":"Download the whole game now ({gb} GB)","dataNoRoom":"Not enough browser storage for the whole game: it keeps downloading as you play.","dataStreamHelp":"Pieces are downloaded when the game needs them and kept on this device ({n} so far).","dataComplete":"The whole game is on this device.","dataProgress":"Whole game: {done} / {total} pieces · {a} / {b} GB","touchMode":"Touch controls","touchAuto":"Automatic","editTouch":"Edit the touch layout","bootGfx":"Preparing graphics","bootGfxD":"{done} / {total} graphics programs","bootGfxDevice":"Opening the graphics device","bootDataD":"{p} % · {a} / {b} MB · {s} MB/s","bootWorldD":"{n} pictures · {fps} fps","needChrome":"On a phone or tablet, open this game in Google Chrome.","tc":{"edit":"Edit layout","done":"Done","reset":"Reset","size":"Size","opacity":"Opacity","all":"all controls","selected":"selected control","context":"Shown","hint":"Drag a control to move it. Tap one to pick it, then change its size."}},
    fr: {"menuClose":"Fermer le menu","menuLeave":"Quitter le jeu","stOther":"Autre jeu {n}","stCount":"Jeux : {n}","storage":"Stockage","stUsedS":"{used} utilisés","stKept":"Sur cet appareil ({need})","stLoading":"Téléchargement ({need})","stBlocked":"Ce navigateur refuse de garder le jeu (fenêtre privée, ou données de site bloquées). Supprimer d’autres jeux n’y changera rien : ouvre-le dans une fenêtre normale, ou réessaie.","stBlockedS":"Refusé par le navigateur","stShort":"Ce jeu a besoin de {need} et il reste {free} : libère {lack} pour le garder sur cet appareil. D’ici là, il est retéléchargé à chaque visite.","stShortS":"Libère {lack} ({need} nécessaires)","stRoom":"Ce jeu a besoin de {need} et il reste {free} : il y a la place de le garder sur cet appareil.","stRoomS":"Pas encore gardé ({need} nécessaires)","stUsed":"{used} utilisés · {free} libres","stKeep":"Garder ce jeu ({need})","stWorking":"Un instant…","stKeepNo":"Le navigateur n’a pas gardé le jeu. Libère plus de place, puis réessaie.","stDelete":"Supprimer","stSure":"Supprimer {size} ?","stPlaying":"En cours","stRest":"Sauvegardes et autres données","stReading":"Lecture du stockage…","stNone":"Aucun jeu n’est stocké ici.","stBusy":"Ces données sont utilisées : ferme le jeu dans les autres onglets, puis réessaie.","stNote":"Les sauvegardes ne sont jamais supprimées ici. Un jeu supprimé se retélécharge la prochaine fois que tu y joues.","stBack":"Retour","exportLogs":"Exporter les journaux","logsCopy":"Copier","logsCopied":"Copié","logsClose":"Fermer","bootStuck":"Rien n’avance depuis {s} s. Exporte les journaux (menu) et envoie-les au support.","reload":"Recharger","lpLoad":"Chargement des données","lpData":"Données du jeu","lpDataD":"{p} % · reste {mb} Mo","lpGfx":"Compilation des shaders","lpGfxD":"{n} restants","gameData":"Données du jeu","dataStream":"Télécharger en jouant","dataAll":"Télécharger tout le jeu maintenant ({gb} Go)","dataNoRoom":"Pas assez de stockage dans le navigateur pour tout le jeu : il continue de se télécharger en jouant.","dataStreamHelp":"Les morceaux sont téléchargés quand le jeu en a besoin et gardés sur cet appareil ({n} pour l’instant).","dataComplete":"Tout le jeu est sur cet appareil.","dataProgress":"Jeu complet : {done} / {total} morceaux · {a} / {b} Go","touchMode":"Commandes tactiles","touchAuto":"Automatique","editTouch":"Modifier la disposition tactile","bootGfx":"Préparation des graphismes","bootGfxD":"{done} / {total} programmes graphiques","bootGfxDevice":"Ouverture de la carte graphique","bootDataD":"{p} % · {a} / {b} Mo · {s} Mo/s","bootWorldD":"{n} images · {fps} i/s","needChrome":"Sur téléphone ou tablette, ouvre ce jeu dans Google Chrome.","tc":{"edit":"Modifier la disposition","done":"Terminé","reset":"Réinitialiser","size":"Taille","opacity":"Opacité","all":"toutes les commandes","selected":"commande choisie","context":"Affiché","hint":"Fais glisser une commande pour la déplacer. Touche-la pour la choisir, puis change sa taille."}},
    es: {"menuClose":"Cerrar el menú","menuLeave":"Salir del juego","stOther":"Otro juego {n}","stCount":"Juegos: {n}","storage":"Almacenamiento","stUsedS":"{used} usados","stKept":"En este dispositivo ({need})","stLoading":"Descargando ({need})","stBlocked":"Este navegador no permite guardar el juego (ventana privada o datos del sitio bloqueados). Borrar otros juegos no servirá: ábrelo en una ventana normal o inténtalo de nuevo.","stBlockedS":"Rechazado por el navegador","stShort":"Este juego necesita {need} y solo quedan {free}: libera {lack} para guardarlo en este dispositivo. Mientras tanto se descarga en cada visita.","stShortS":"Libera {lack} (necesita {need})","stRoom":"Este juego necesita {need} y quedan {free}: hay espacio para guardarlo en este dispositivo.","stRoomS":"Aún sin guardar (necesita {need})","stUsed":"{used} usados · {free} libres","stKeep":"Guardar este juego ({need})","stWorking":"Un momento…","stKeepNo":"El navegador no guardó el juego. Libera más espacio e inténtalo de nuevo.","stDelete":"Borrar","stSure":"¿Borrar {size}?","stPlaying":"Jugando","stRest":"Partidas y otros datos","stReading":"Leyendo el almacenamiento…","stNone":"No hay ningún juego guardado aquí.","stBusy":"Estos datos están en uso: cierra el juego en las otras pestañas e inténtalo de nuevo.","stNote":"Las partidas guardadas nunca se borran aquí. Un juego borrado se descarga de nuevo la próxima vez que juegues.","stBack":"Volver","exportLogs":"Exportar los registros","logsCopy":"Copiar","logsCopied":"Copiado","logsClose":"Cerrar","bootStuck":"Nada avanza desde hace {s} s. Exporta los registros (menú) y envíalos al soporte.","reload":"Recargar","lpLoad":"Cargando datos","lpData":"Datos del juego","lpDataD":"{p} % · faltan {mb} MB","lpGfx":"Compilando shaders","lpGfxD":"quedan {n}","gameData":"Datos del juego","dataStream":"Descargar mientras juegas","dataAll":"Descargar todo el juego ahora ({gb} GB)","dataNoRoom":"No hay espacio suficiente en el navegador para todo el juego: se sigue descargando mientras juegas.","dataStreamHelp":"Las partes se descargan cuando el juego las necesita y se guardan en este dispositivo ({n} por ahora).","dataComplete":"Todo el juego está en este dispositivo.","dataProgress":"Juego completo: {done} / {total} partes · {a} / {b} GB","touchMode":"Controles táctiles","touchAuto":"Automático","editTouch":"Editar la disposición táctil","bootGfx":"Preparando los gráficos","bootGfxD":"{done} / {total} programas gráficos","bootGfxDevice":"Abriendo la tarjeta gráfica","bootDataD":"{p} % · {a} / {b} MB · {s} MB/s","bootWorldD":"{n} imágenes · {fps} fps","needChrome":"En móvil o tableta, abre este juego en Google Chrome.","tc":{"edit":"Editar disposición","done":"Listo","reset":"Restablecer","size":"Tamaño","opacity":"Opacidad","all":"todos los controles","selected":"control elegido","context":"Mostrado","hint":"Arrastra un control para moverlo. Tócalo para elegirlo y cambia su tamaño."}},
    de: {"menuClose":"Menü schließen","menuLeave":"Spiel verlassen","stOther":"Anderes Spiel {n}","stCount":"Spiele: {n}","storage":"Speicher","stUsedS":"{used} belegt","stKept":"Auf diesem Gerät ({need})","stLoading":"Wird heruntergeladen ({need})","stBlocked":"Dieser Browser darf das Spiel nicht behalten (privates Fenster oder Websitedaten blockiert). Andere Spiele zu löschen hilft nicht: Öffne es in einem normalen Fenster oder versuche es erneut.","stBlockedS":"Vom Browser abgelehnt","stShort":"Dieses Spiel braucht {need}, frei sind nur {free}: Gib {lack} frei, um es auf diesem Gerät zu behalten. Bis dahin wird es bei jedem Besuch neu geladen.","stShortS":"{lack} freigeben ({need} nötig)","stRoom":"Dieses Spiel braucht {need}, frei sind {free}: Es passt auf dieses Gerät.","stRoomS":"Noch nicht behalten ({need} nötig)","stUsed":"{used} belegt · {free} frei","stKeep":"Spiel behalten ({need})","stWorking":"Einen Moment…","stKeepNo":"Der Browser hat das Spiel nicht behalten. Gib mehr Platz frei und versuche es erneut.","stDelete":"Löschen","stSure":"{size} löschen?","stPlaying":"Läuft","stRest":"Spielstände und andere Daten","stReading":"Speicher wird gelesen…","stNone":"Hier ist kein Spiel gespeichert.","stBusy":"Diese Daten werden benutzt: Schließe das Spiel in den anderen Tabs und versuche es erneut.","stNote":"Spielstände werden hier nie gelöscht. Ein gelöschtes Spiel wird beim nächsten Spielen neu geladen.","stBack":"Zurück","exportLogs":"Protokolle exportieren","logsCopy":"Kopieren","logsCopied":"Kopiert","logsClose":"Schließen","bootStuck":"Seit {s} s kein Fortschritt. Exportiere die Protokolle (Menü) und schick sie an den Support.","reload":"Neu laden","lpLoad":"Daten werden geladen","lpData":"Spieldaten","lpDataD":"{p} % · noch {mb} MB","lpGfx":"Shader werden kompiliert","lpGfxD":"noch {n}","gameData":"Spieldaten","dataStream":"Beim Spielen herunterladen","dataAll":"Ganzes Spiel jetzt herunterladen ({gb} GB)","dataNoRoom":"Nicht genug Browser-Speicher für das ganze Spiel: Es wird weiter beim Spielen heruntergeladen.","dataStreamHelp":"Stücke werden geladen, wenn das Spiel sie braucht, und auf diesem Gerät behalten (bisher {n}).","dataComplete":"Das ganze Spiel ist auf diesem Gerät.","dataProgress":"Ganzes Spiel: {done} / {total} Stücke · {a} / {b} GB","touchMode":"Touch-Steuerung","touchAuto":"Automatisch","editTouch":"Touch-Layout bearbeiten","bootGfx":"Grafik wird vorbereitet","bootGfxD":"{done} / {total} Grafikprogramme","bootGfxDevice":"Grafikkarte wird geöffnet","bootDataD":"{p} % · {a} / {b} MB · {s} MB/s","bootWorldD":"{n} Bilder · {fps} fps","needChrome":"Auf Handy oder Tablet öffne dieses Spiel in Google Chrome.","tc":{"edit":"Layout bearbeiten","done":"Fertig","reset":"Zurücksetzen","size":"Größe","opacity":"Deckkraft","all":"alle Tasten","selected":"gewählte Taste","context":"Angezeigt","hint":"Ziehe eine Taste, um sie zu verschieben. Tippe sie an, um sie zu wählen, und ändere ihre Größe."}},
    it: {"menuClose":"Chiudi il menu","menuLeave":"Esci dal gioco","stOther":"Altro gioco {n}","stCount":"Giochi: {n}","storage":"Archiviazione","stUsedS":"{used} usati","stKept":"Su questo dispositivo ({need})","stLoading":"Download in corso ({need})","stBlocked":"Questo browser rifiuta di conservare il gioco (finestra privata o dati del sito bloccati). Eliminare altri giochi non servirà: aprilo in una finestra normale o riprova.","stBlockedS":"Rifiutato dal browser","stShort":"Questo gioco richiede {need} e restano solo {free}: libera {lack} per conservarlo su questo dispositivo. Fino ad allora si riscarica a ogni visita.","stShortS":"Libera {lack} (servono {need})","stRoom":"Questo gioco richiede {need} e restano {free}: c’è spazio per conservarlo su questo dispositivo.","stRoomS":"Non ancora conservato (servono {need})","stUsed":"{used} usati · {free} liberi","stKeep":"Conserva questo gioco ({need})","stWorking":"Un momento…","stKeepNo":"Il browser non ha conservato il gioco. Libera altro spazio e riprova.","stDelete":"Elimina","stSure":"Eliminare {size}?","stPlaying":"In gioco","stRest":"Salvataggi e altri dati","stReading":"Lettura dello spazio…","stNone":"Nessun gioco è conservato qui.","stBusy":"Questi dati sono in uso: chiudi il gioco nelle altre schede e riprova.","stNote":"I salvataggi non vengono mai eliminati qui. Un gioco eliminato si riscarica la prossima volta che giochi.","stBack":"Indietro","exportLogs":"Esporta i log","logsCopy":"Copia","logsCopied":"Copiato","logsClose":"Chiudi","bootStuck":"Nessun progresso da {s} s. Esporta i log (menu) e inviali al supporto.","reload":"Ricarica","lpLoad":"Caricamento dati","lpData":"Dati del gioco","lpDataD":"{p} % · mancano {mb} MB","lpGfx":"Compilazione shader","lpGfxD":"{n} rimasti","gameData":"Dati del gioco","dataStream":"Scarica mentre giochi","dataAll":"Scarica tutto il gioco ora ({gb} GB)","dataNoRoom":"Spazio del browser insufficiente per tutto il gioco: continua a scaricarsi mentre giochi.","dataStreamHelp":"I pezzi si scaricano quando il gioco ne ha bisogno e restano su questo dispositivo ({n} finora).","dataComplete":"Tutto il gioco è su questo dispositivo.","dataProgress":"Gioco completo: {done} / {total} pezzi · {a} / {b} GB","touchMode":"Comandi touch","touchAuto":"Automatico","editTouch":"Modifica la disposizione touch","bootGfx":"Preparazione della grafica","bootGfxD":"{done} / {total} programmi grafici","bootGfxDevice":"Apertura della scheda video","bootDataD":"{p} % · {a} / {b} MB · {s} MB/s","bootWorldD":"{n} immagini · {fps} fps","needChrome":"Su telefono o tablet, apri questo gioco in Google Chrome.","tc":{"edit":"Modifica disposizione","done":"Fatto","reset":"Ripristina","size":"Dimensione","opacity":"Opacità","all":"tutti i comandi","selected":"comando scelto","context":"Mostrato","hint":"Trascina un comando per spostarlo. Toccalo per sceglierlo, poi cambia la sua dimensione."}},
    pt: {"menuClose":"Fechar o menu","menuLeave":"Sair do jogo","stOther":"Outro jogo {n}","stCount":"Jogos: {n}","storage":"Armazenamento","stUsedS":"{used} usados","stKept":"Neste aparelho ({need})","stLoading":"Baixando ({need})","stBlocked":"Este navegador se recusa a guardar o jogo (janela privada ou dados do site bloqueados). Apagar outros jogos não vai ajudar: abra em uma janela normal ou tente de novo.","stBlockedS":"Recusado pelo navegador","stShort":"Este jogo precisa de {need} e só há {free} livres: libere {lack} para guardá-lo neste aparelho. Até lá, ele é baixado a cada visita.","stShortS":"Libere {lack} (precisa de {need})","stRoom":"Este jogo precisa de {need} e há {free} livres: há espaço para guardá-lo neste aparelho.","stRoomS":"Ainda não guardado (precisa de {need})","stUsed":"{used} usados · {free} livres","stKeep":"Guardar este jogo ({need})","stWorking":"Um momento…","stKeepNo":"O navegador não guardou o jogo. Libere mais espaço e tente de novo.","stDelete":"Apagar","stSure":"Apagar {size}?","stPlaying":"Jogando","stRest":"Saves e outros dados","stReading":"Lendo o armazenamento…","stNone":"Nenhum jogo está guardado aqui.","stBusy":"Estes dados estão em uso: feche o jogo nas outras abas e tente de novo.","stNote":"Os saves nunca são apagados aqui. Um jogo apagado é baixado de novo na próxima vez que você jogar.","stBack":"Voltar","exportLogs":"Exportar os registros","logsCopy":"Copiar","logsCopied":"Copiado","logsClose":"Fechar","bootStuck":"Nada avança há {s} s. Exporte os registros (menu) e envie ao suporte.","reload":"Recarregar","lpLoad":"Carregando dados","lpData":"Dados do jogo","lpDataD":"{p} % · faltam {mb} MB","lpGfx":"Compilando shaders","lpGfxD":"faltam {n}","gameData":"Dados do jogo","dataStream":"Baixar enquanto joga","dataAll":"Baixar o jogo inteiro agora ({gb} GB)","dataNoRoom":"Não há espaço suficiente no navegador para o jogo inteiro: ele continua sendo baixado enquanto você joga.","dataStreamHelp":"As partes são baixadas quando o jogo precisa delas e ficam neste aparelho ({n} até agora).","dataComplete":"O jogo inteiro está neste aparelho.","dataProgress":"Jogo inteiro: {done} / {total} partes · {a} / {b} GB","touchMode":"Controles de toque","touchAuto":"Automático","editTouch":"Editar o layout de toque","bootGfx":"Preparando os gráficos","bootGfxD":"{done} / {total} programas gráficos","bootGfxDevice":"Abrindo a placa de vídeo","bootDataD":"{p} % · {a} / {b} MB · {s} MB/s","bootWorldD":"{n} imagens · {fps} fps","needChrome":"No celular ou tablet, abra este jogo no Google Chrome.","tc":{"edit":"Editar layout","done":"Pronto","reset":"Redefinir","size":"Tamanho","opacity":"Opacidade","all":"todos os controles","selected":"controle escolhido","context":"Mostrado","hint":"Arraste um controle para movê-lo. Toque nele para escolher e mude o tamanho."}},
    pl: {"menuClose":"Zamknij menu","menuLeave":"Wyjdź z gry","stOther":"Inna gra {n}","stCount":"Gry: {n}","storage":"Pamięć","stUsedS":"Zajęte: {used}","stKept":"Na tym urządzeniu ({need})","stLoading":"Pobieranie ({need})","stBlocked":"Ta przeglądarka nie pozwala zachować gry (okno prywatne lub zablokowane dane witryn). Usunięcie innych gier nie pomoże: otwórz ją w zwykłym oknie lub spróbuj ponownie.","stBlockedS":"Odmowa przeglądarki","stShort":"Ta gra potrzebuje {need}, a wolne jest tylko {free}: zwolnij {lack}, aby zachować ją na tym urządzeniu. Do tego czasu pobiera się przy każdej wizycie.","stShortS":"Zwolnij {lack} (potrzeba {need})","stRoom":"Ta gra potrzebuje {need}, a wolne jest {free}: zmieści się na tym urządzeniu.","stRoomS":"Jeszcze nie zachowana (potrzeba {need})","stUsed":"Zajęte {used} · wolne {free}","stKeep":"Zachowaj tę grę ({need})","stWorking":"Chwileczkę…","stKeepNo":"Przeglądarka nie zachowała gry. Zwolnij więcej miejsca i spróbuj ponownie.","stDelete":"Usuń","stSure":"Usunąć {size}?","stPlaying":"W grze","stRest":"Zapisy i inne dane","stReading":"Odczyt pamięci…","stNone":"Nie ma tu żadnej gry.","stBusy":"Te dane są używane: zamknij grę w innych kartach i spróbuj ponownie.","stNote":"Zapisy nigdy nie są tu usuwane. Usunięta gra pobierze się ponownie przy następnym uruchomieniu.","stBack":"Wstecz","exportLogs":"Eksportuj dzienniki","logsCopy":"Kopiuj","logsCopied":"Skopiowano","logsClose":"Zamknij","bootStuck":"Brak postępu od {s} s. Wyeksportuj dzienniki (menu) i wyślij je do pomocy technicznej.","reload":"Odśwież","lpLoad":"Wczytywanie danych","lpData":"Dane gry","lpDataD":"{p} % · zostało {mb} MB","lpGfx":"Kompilacja shaderów","lpGfxD":"zostało {n}","gameData":"Dane gry","dataStream":"Pobieraj podczas gry","dataAll":"Pobierz teraz całą grę ({gb} GB)","dataNoRoom":"Za mało miejsca w przeglądarce na całą grę: dalej pobiera się podczas gry.","dataStreamHelp":"Części są pobierane, gdy gra ich potrzebuje, i zostają na tym urządzeniu (na razie {n}).","dataComplete":"Cała gra jest na tym urządzeniu.","dataProgress":"Cała gra: {done} / {total} części · {a} / {b} GB","touchMode":"Sterowanie dotykowe","touchAuto":"Automatycznie","editTouch":"Edytuj układ dotykowy","bootGfx":"Przygotowywanie grafiki","bootGfxD":"{done} / {total} programów graficznych","bootGfxDevice":"Otwieranie karty graficznej","bootDataD":"{p} % · {a} / {b} MB · {s} MB/s","bootWorldD":"{n} klatek · {fps} kl./s","needChrome":"Na telefonie lub tablecie otwórz tę grę w Google Chrome.","tc":{"edit":"Edytuj układ","done":"Gotowe","reset":"Przywróć","size":"Rozmiar","opacity":"Krycie","all":"wszystkie przyciski","selected":"wybrany przycisk","context":"Widok","hint":"Przeciągnij przycisk, aby go przesunąć. Dotknij go, aby go wybrać, i zmień rozmiar."}},
    tr: {"menuClose":"Menüyü kapat","menuLeave":"Oyundan çık","stOther":"Diğer oyun {n}","stCount":"Oyun: {n}","storage":"Depolama","stUsedS":"{used} kullanılıyor","stKept":"Bu cihazda ({need})","stLoading":"İndiriliyor ({need})","stBlocked":"Bu tarayıcı oyunu saklamayı reddediyor (gizli pencere veya engellenmiş site verileri). Diğer oyunları silmek işe yaramaz: normal bir pencerede aç veya tekrar dene.","stBlockedS":"Tarayıcı reddetti","stShort":"Bu oyun için {need} gerekli, yalnızca {free} boş: bu cihazda saklamak için {lack} boşalt. O zamana kadar her ziyarette yeniden indirilir.","stShortS":"{lack} boşalt ({need} gerekli)","stRoom":"Bu oyun için {need} gerekli, {free} boş: bu cihazda saklamak için yer var.","stRoomS":"Henüz saklanmadı ({need} gerekli)","stUsed":"{used} dolu · {free} boş","stKeep":"Bu oyunu sakla ({need})","stWorking":"Bir saniye…","stKeepNo":"Tarayıcı oyunu saklamadı. Daha fazla yer aç ve tekrar dene.","stDelete":"Sil","stSure":"{size} silinsin mi?","stPlaying":"Oynanıyor","stRest":"Kayıtlar ve diğer veriler","stReading":"Depolama okunuyor…","stNone":"Burada saklanan oyun yok.","stBusy":"Bu veriler kullanımda: oyunu diğer sekmelerde kapat ve tekrar dene.","stNote":"Kayıtlar burada asla silinmez. Silinen oyun, bir sonraki oynayışında yeniden indirilir.","stBack":"Geri","exportLogs":"Günlükleri dışa aktar","logsCopy":"Kopyala","logsCopied":"Kopyalandı","logsClose":"Kapat","bootStuck":"{s} sn’dir ilerleme yok. Günlükleri dışa aktar (menü) ve desteğe gönder.","reload":"Yenile","lpLoad":"Veri yükleniyor","lpData":"Oyun verisi","lpDataD":"%{p} · {mb} MB kaldı","lpGfx":"Shader derleniyor","lpGfxD":"{n} kaldı","gameData":"Oyun verisi","dataStream":"Oynarken indir","dataAll":"Oyunun tamamını şimdi indir ({gb} GB)","dataNoRoom":"Tarayıcıda oyunun tamamı için yeterli yer yok: oynarken indirilmeye devam ediyor.","dataStreamHelp":"Parçalar oyun ihtiyaç duyduğunda indirilir ve bu cihazda tutulur (şimdiye kadar {n}).","dataComplete":"Oyunun tamamı bu cihazda.","dataProgress":"Oyunun tamamı: {done} / {total} parça · {a} / {b} GB","touchMode":"Dokunmatik kontroller","touchAuto":"Otomatik","editTouch":"Dokunmatik düzeni düzenle","bootGfx":"Grafikler hazırlanıyor","bootGfxD":"{done} / {total} grafik programı","bootGfxDevice":"Ekran kartı açılıyor","bootDataD":"{p} % · {a} / {b} MB · {s} MB/sn","bootWorldD":"{n} kare · {fps} fps","needChrome":"Telefon veya tablette bu oyunu Google Chrome'da aç.","tc":{"edit":"Düzeni düzenle","done":"Bitti","reset":"Sıfırla","size":"Boyut","opacity":"Opaklık","all":"tüm kontroller","selected":"seçili kontrol","context":"Gösterilen","hint":"Taşımak için bir kontrolü sürükle. Seçmek için dokun, sonra boyutunu değiştir."}}
  };
  const APPLE_MOBILE = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const HANDHELD = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && !matchMedia('(pointer: fine)').matches);
  let lang = 'en';
  const text = (key, vars) => {
    const s = (TX[lang] && TX[lang][key]) || TX.en[key] || key;
    return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)) : s;
  };
  const num = (v, digits = 0) => new Intl.NumberFormat(lang, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
  const clean = (s) => String(s || '').replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '…').replace(/(?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+/g, '…').slice(0, 400);

  // ---------- the page log: console and uncaught errors, the last 3000 lines
  const book = [], lastError = { text: '', at: 0 };
  function push(level, args) {
    try {
      const s = [...args].map((x) => (x && x.stack) || (x && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ').slice(0, 2000);
      book.push(new Date().toISOString().slice(11, 23) + ' ' + level + ' ' + s);
      if (book.length > 3000) book.shift();
      if (level === 'ERROR') { lastError.text = s; lastError.at = performance.now(); }
    } catch (e) {}
  }
  for (const level of ['log', 'warn', 'error']) {
    const plain = console[level];
    console[level] = function () { push(level.toUpperCase(), arguments); return plain.apply(console, arguments); };
  }
  addEventListener('error', (e) => { if (e.message) push('ERROR', [e.message + (e.filename ? ' @ ' + e.filename.split('/').pop() + ':' + e.lineno : '')]); });
  addEventListener('unhandledrejection', (e) => push('ERROR', ['unhandled rejection:', e.reason]));

  // ---------- the black box: the last lines kept in localStorage, so a tab the system killed still tells its story
  const BOX = 'pe-box:' + location.pathname;
  let opt = null, before = null;
  const stateNow = () => { try { return (opt && opt.state && opt.state()) || {}; } catch (e) { return {}; } };
  function boxSave(closed) {
    try {
      localStorage.setItem(BOX, JSON.stringify({ at: new Date().toISOString(), closed: !!closed, hidden: document.hidden, state: stateNow(), log: book.slice(-150) }));
    } catch (e) {}
  }
  function logs(o) {
    opt = o;
    try {
      const b = JSON.parse(localStorage.getItem(BOX) || 'null');
      if (b && !b.closed) {
        before = b;
        push('WARN', ['previous session ended without closing at ' + b.at + ' (' + JSON.stringify(b.state) + ', ' + (b.hidden ? 'page hidden' : 'page visible') + '): tab killed or reloaded']);
      }
    } catch (e) {}
    // every second on iPhone / iPad, where the tab is killed and its last seconds matter; every 5 s elsewhere
    setInterval(() => { if (!document.hidden) boxSave(false); }, APPLE_MOBILE ? 1000 : 5000);
    addEventListener('visibilitychange', () => boxSave(false));
    addEventListener('pagehide', () => boxSave(true));
  }
  function logText() {
    let head = [];
    try { head = (opt && opt.header && opt.header()) || []; } catch (e) { head = ['header: ' + e]; }
    return [(opt ? opt.game : 'game') + ' · PlayEngine logs ' + new Date().toISOString(), 'page ' + location.href, 'browser ' + navigator.userAgent,
      'isolated ' + self.crossOriginIsolated + ' / SharedArrayBuffer ' + (typeof SharedArrayBuffer === 'function') + ' / WebGPU ' + !!navigator.gpu +
        ' / OPFS ' + !!(navigator.storage && navigator.storage.getDirectory) + ' / Cache Storage ' + !!self.caches,
      'handheld ' + HANDHELD + ' / apple mobile ' + APPLE_MOBILE + ' / cores ' + navigator.hardwareConcurrency + ' / memory ' + (navigator.deviceMemory || '?') +
        ' GB / screen ' + screen.width + 'x' + screen.height + ' @' + devicePixelRatio,
      'state ' + JSON.stringify(stateNow()), ...head, '', '--- page log', ...book,
      ...(before ? ['', '--- previous session: ended WITHOUT closing (tab killed or reloaded), last saved ' + before.at + ', ' + (before.hidden ? 'page hidden' : 'page visible'),
        'state ' + JSON.stringify(before.state), ...before.log] : [])].join('\n');
  }
  function exportLogs() {
    const all = logText(), name = ((opt && opt.id) || 'game') + '-logs-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.txt';
    // iPhone / iPad drop a download made by a framed page without a word: the share sheet there, else the text on screen
    if (APPLE_MOBILE) {
      const file = typeof File === 'function' ? new File([all], name, { type: 'text/plain' }) : null;
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) return navigator.share({ files: [file], title: name }).catch((e) => { if (!e || e.name !== 'AbortError') showLogs(all); });
      return showLogs(all);
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([all], { type: 'text/plain' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }
  function showLogs(all) {
    const box = document.createElement('div');
    box.className = 'pe-logs';
    box.innerHTML = '<div><h2></h2><textarea readonly></textarea><p><button class="btn is-primary" type="button"></button> <button class="btn" type="button"></button></p></div>';
    box.querySelector('h2').textContent = text('exportLogs');
    const area = box.querySelector('textarea'), [copy, close] = box.querySelectorAll('button');
    area.value = all;
    copy.textContent = text('logsCopy');
    close.textContent = text('logsClose');
    copy.addEventListener('click', () => {
      const done = () => { copy.textContent = text('logsCopied'); };
      area.focus(); area.select();
      (navigator.clipboard ? navigator.clipboard.writeText(all) : Promise.reject()).then(done, () => { try { if (document.execCommand('copy')) done(); } catch (e) {} });
    });
    close.addEventListener('click', () => box.remove());
    document.body.append(box);
  }

  // ---------- the boot window's error, in red in place of its bars
  function bootError(ui, message, o) {
    let box = ui.el.querySelector('.pe-boot-error');
    ui.el.classList.toggle('pe-boot-err', !!message);
    if (!message) { if (box) box.remove(); return; }
    if (!box) {
      box = document.createElement('div');
      box.className = 'pe-boot-error';
      box.setAttribute('role', 'alert');
      box.innerHTML = '<p></p><div><button class="btn f" type="button" data-act="export-logs"></button></div>';
      (ui.el.querySelector('.pe-boot-core') || ui.el).append(box);
    }
    box.querySelector('p').textContent = message;
    box.querySelector('[data-act="export-logs"]').textContent = text('exportLogs');
    if (o && o.fatal && !box.querySelector('[data-act="reload"]')) {
      const again = document.createElement('button');
      again.className = 'btn is-primary f';
      again.type = 'button';
      again.dataset.act = 'reload';
      again.textContent = text('reload');
      box.lastChild.prepend(again, ' ');
    }
  }

  // ---------- the loading pill
  function pill(src) {
    const el = document.createElement('div');
    el.id = 'pe-pill';
    el.className = 'quiet';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<div><b></b><span></span></div><p><i></i></p>';
    document.body.append(el);
    const label = el.querySelector('b'), count = el.querySelector('span'), bar = el.querySelector('i');
    let shownAt = 0, most = 0, waited = src.waitMs(), storedUntil = 0;
    setInterval(() => {
      const now = performance.now(), data = src.data(), left = src.compiling(), total = src.waitMs();
      // the game waiting on data it already has (slow storage): over 30 ms of these 200 ms
      if (!data && !left && total - waited > 30) storedUntil = now + 600;
      waited = total;
      if (!left) most = 0;
      if (src.off() || (!data && !left && now >= storedUntil)) {
        if (src.off() || now - shownAt > 600) el.classList.add('quiet');   // 600 ms at least: a quick load does not flicker
        return;
      }
      shownAt = now;
      el.classList.toggle('gfx', !data && left > 0);
      let f = 1;
      if (data) {
        f = Math.min(1, data.got / data.total);
        label.textContent = text('lpData');
        count.textContent = text('lpDataD', { p: Math.floor(100 * f), mb: num(Math.max(0, data.total - data.got) / 1048576) });
      } else if (left) {
        most = Math.max(most, left);
        f = 1 - left / most;
        label.textContent = text('lpGfx');
        count.textContent = text('lpGfxD', { n: left });
      } else {
        label.textContent = text('lpLoad');
        count.textContent = '';
      }
      bar.style.width = (100 * f).toFixed(1) + '%';
      el.classList.remove('quiet');
    }, 200);
    return el;
  }

  // ---------- browser storage: what every PlayTab game of this site keeps here, and the means to free it (docs/10 § Storage)
  // Only stores known to hold downloaded game data can be deleted. Anything else may be a save: it is counted, never offered.
  // A port names its own with PEPage.storage(); this list is for the games put online before that.
  const KNOWN = [[/^opfs:gtasa-pieces-/, 'GTA San Andreas'], [/^opfs:astroneer-(data|code|pipes)$/, 'Astroneer'], [/^opfs:backrooms-(data|code|pipes)$/, 'Escape the Backrooms'],
    [/^opfs:bendy-data$/, 'Bendy'], [/^opfs:cp-data$/, 'CloverPit'], [/^opfs:crack-data$/, 'Crack'], [/^opfs:cuphead-data$/, 'Cuphead'], [/^opfs:ddlc-data$/, 'Doki Doki Literature Club'],
    [/^opfs:il-data$/, 'Iron Lung'], [/^opfs:msc-data$/, 'My Summer Car'], [/^opfs:pi-data$/, 'Plague Inc'], [/^opfs:portal1-data$/, 'Portal'], [/^opfs:repo-data$/, 'R.E.P.O.'],
    [/^opfs:subnautica-data$/, 'Subnautica'], [/^opfs:ss-data$/, 'Subway Surfers'], [/^opfs:forest-data$/, 'The Forest'], [/^opfs:om-data$/, 'Omori'], [/^opfs:hk-data$/, 'Hollow Knight'],
    [/^opfs:deadspace$/, 'Dead Space'], [/^cache:roam-data$/, 'ROAM0120'], [/^cache:pe-uew-data:/, 'Leaf it Alone'], [/^cache:pe-uew-potatoplease:/, 'Potato Please']];
  // The consoles' pages share their stores: a piece's address tells its game. One of these words is in it (page folder, disc
  // folder or data repo). The address itself is never shown: a game missing here is "Other game".
  const CONSOLES = [[/^ps2web-disc (\S+) /, 'PS2'], [/^pspweb-disc (\S+) /, 'PSP'], [/^ps2web-engine$/, 'PS2'], [/^pspweb-engine$/, 'PSP'], [/^xbox-disc-v1$/, 'Xbox'], [/^ds1-disc-v1$/, 'Xbox 360']];
  const TITLES = {
    PS2: { 'pe_ben10poe': 'Ben 10: Protector of Earth', 'pe_cce cne cce': 'Canis Canem Edit', 'pe_toystory3': 'Toy Story 3', 'pe_nun1': 'Naruto: Ultimate Ninja', 'pe_nun4': 'Naruto Shippuden: Ultimate Ninja 4', 'pe_nun5': 'Naruto Shippuden: Ultimate Ninja 5',
      'pe_tekken5 tekken5 pe_tk5 tk5': 'Tekken 5', 'pe_metalsluganthology msa': 'Metal Slug Anthology', 'pe_madagascar mdg': 'Madagascar', 'r_gow2 pe_gow2': 'God of War II', 'pe_gtasa r_gtasa gtsa gtasa': 'GTA San Andreas', 'spy1 spyro': 'Spyro: Enter the Dragonfly', 'hit1 hitman': 'Hitman', 'sotc1 sotc': 'Shadow of the Colossus', 'vx vexx': 'Vexx',
      'blk black': 'Black', 'kz1 killzone': 'Killzone', djffny: 'Def Jam: Fight for NY', swbf2: 'Star Wars: Battlefront II', 'dvr3 driv3r': 'Driv3r', 'lotrtrotk lotr': 'The Lord of the Rings: The Return of the King',
      'vero recvx': 'Resident Evil Code: Veronica X', tcnyc: 'True Crime: New York City', dhd: 'Downhill Domination', 'ree4 re4': 'Resident Evil 4', b3td: 'Burnout 3: Takedown', 'dmc3da dmc3': 'Devil May Cry 3', ffst1: 'FIFA Street',
      'ffst2 ffstreet2': 'FIFA Street 2', scct: 'Splinter Cell: Chaos Theory', thaw: "Tony Hawk's American Wasteland", nfsu2: 'Need for Speed Underground 2', fif05: 'FIFA 2005', fif11: 'FIFA 11', fif13: 'FIFA 13',
      dbzbt1: 'Dragon Ball Z: Budokai Tenkaichi', dbzbt2: 'Dragon Ball Z: Budokai Tenkaichi 2', dbzbt3: 'Dragon Ball Z: Budokai Tenkaichi 3', ffx: 'Final Fantasy X', 'okh1 kh': 'Kingdom Hearts', 'okh2 kh2': 'Kingdom Hearts II',
      'pehess10 pes10': 'PES 2010', 'pehess13 pes13': 'PES 2013', 'pehess14 pes14': 'PES 2014', 'prfc pridefc': 'Pride FC', fma1: 'Fullmetal Alchemist and the Broken Angel', fma2: 'Fullmetal Alchemist 2', rcpgt3: 'Gran Turismo 3',
      jlrth: 'Jet Li: Rise to Honor', 'pop1 pop': 'Prince of Persia', 'w3d worms3d': 'Worms 3D', 'pe_sly1 sly1': 'Sly Raccoon', 'pe_sly2 sly2': 'Sly 2: Band of Thieves' },
    Xbox: { 'x_007eon 007eonx': '007: Everything or Nothing', 'x_007nf 007nfx': '007: Nightfire', 'x_cnk cnk': 'Crash Nitro Kart', 'x_doa3 doa3x': 'Dead or Alive 3', 'x_fable fablex': 'Fable', 'x_gtasa gtsax': 'GTA San Andreas',
      'x_hce halox': 'Halo: Combat Evolved', 'x_halo2 halo2x': 'Halo 2', 'x_rotk rotkx': 'The Lord of the Rings: The Return of the King', 'x_mh manhuntx': 'Manhunt', 'x_mc3 mc3x': 'Midnight Club 3: DUB Edition Remix',
      x_tesm: 'Morrowind', 'x_nfsmw nfsmwx': 'Need for Speed: Most Wanted', 'pe_popsot popsot': 'Prince of Persia: The Sands of Time' },
    Android: { 'pe_royalmatch royalmatch': 'Royal Match' },
    'Xbox 360': { 'pe_eflc eflc': 'GTA: Episodes from Liberty City', 'pe_l4d l4d': 'Left 4 Dead', 'pe_l4d2 l4d2': 'Left 4 Dead 2', 'pe_nba2k14 nba2k14': 'NBA 2K14', 'x_waw x3_waw waw': 'Call of Duty: World at War', 'x_m2033 x3_m2033 metro': 'Metro 2033', 'x_mll x3_mll mll': 'Metro Last Light', 'x_rdun x3_rdun rdun': 'Red Dead Redemption: Undead Nightmare',
      'x_rdr x3_rdr pe_rdr rdr x3rdr': 'Red Dead Redemption', 'x_ds1 ds1x': 'Dead Space', 'x_ds2 ds2x': 'Dead Space 2', 'x_amr x3_amr amr x3amr': 'Alice: Madness Returns', 'x_twau twau x3twau': 'The Wolf Among Us',
      'x_bsi bsi x3bsi': 'BioShock Infinite', 'x_ha x3_ha ha': 'Hitman: Absolution' },
  };
  const WORDS = new Map();
  for (const c in TITLES) for (const words in TITLES[c]) for (const w of words.split(' ')) WORDS.set(w, [c, TITLES[c][words]]);
  const PAGE = (location.pathname || '').split('/').filter((s) => s && !/\.html?$/.test(s)).pop() || '';
  const wordsOf = (address) => { try { return new URL(address).pathname.toLowerCase().split('/').filter(Boolean); } catch (e) { return []; } };
  // [console, game name ('' = unknown), what tells it from another unknown one]
  function gameAt(address, from) {
    const words = wordsOf(address), mine = storeNames();
    for (const w of words) {
      const known = WORDS.get(w), named = mine['at:' + w];
      if (known) return [known[0], known[1], w];
      if (typeof named === 'string') return [from, named, w];
    }
    return [from, '', /github/.test(address) ? words[1] : words[0]];
  }
  const SAVES_IN = /^(user|userdata|saves?)$/i;   // a saves folder kept beside the game data (Dead Space): never deleted
  const NAMES = 'pe-stores';
  const storeNames = () => { try { return JSON.parse(localStorage.getItem(NAMES) || '{}') || {}; } catch (e) { return {}; } };
  const consoleStore = (key) => key.startsWith('cache:') && CONSOLES.find(([re]) => re.test(key.slice(6)));
  function storeName(key) {
    const mine = storeNames()[key], known = KNOWN.find(([re]) => re.test(key));
    return typeof mine === 'string' ? mine : known ? known[1] : '';
  }
  const inTime = (work, ms, late) => Promise.race([work, new Promise((ok) => setTimeout(ok, ms, late))]);
  function size(bytes) {
    const u = lang === 'fr' ? ['Mo', 'Go'] : ['MB', 'GB'];
    return bytes >= 1e9 ? num(bytes / 1e9, 1) + ' ' + u[1] : num(Math.ceil(Math.max(0, bytes) / 1e6)) + ' ' + u[0];
  }
  async function room() {
    try {
      const e = await inTime(navigator.storage.estimate(), 5000, null);
      if (!e) return null;
      // Brave answers the same 2 GiB quota on every machine, whatever is stored: no free space can be read from it
      const told = !navigator.brave && e.quota > (e.usage || 0);
      return { used: e.usage || 0, free: told ? e.quota - (e.usage || 0) : null };
    } catch (e) { return null; }
  }
  async function opfsSize(h, top) {
    if (h.kind === 'file') return (await h.getFile()).size;
    const kids = [];
    for await (const [name, kid] of h.entries()) if (!(top && SAVES_IN.test(name))) kids.push(opfsSize(kid).catch(() => 0));
    return (await Promise.all(kids)).reduce((a, b) => a + b, 0);
  }
  // every piece of a cache: [address, size]
  async function cached(name) {
    const cache = await caches.open(name);
    return Promise.all((await cache.keys()).map(async (k) => {
      try {
        const r = await cache.match(k);
        return [k.url, r ? Number(r.headers.get('content-length')) || (await r.blob()).size : 0];
      } catch (e) { return [k.url, 0]; }
    }));
  }
  // one entry per game, the biggest first: { name, on (its console, or ''), size, parts: [{ key, urls (a shared store: these only) }] }
  async function storedGames() {
    const jobs = [], games = new Map(), unknown = new Map();
    const add = (on, name, bytes, key, url) => {
      const id = on + '/' + name, g = games.get(id) || { name, on, size: 0, parts: [] };
      let p = g.parts.find((x) => x.key === key);
      if (!p) g.parts.push(p = { key, urls: url ? [] : null });
      if (url) p.urls.push(url);
      g.size += bytes;
      games.set(id, g);
    };
    const addAt = (address, from, bytes, key, url) => {
      const [on, name, w] = gameAt(address, from);
      if (!name && !unknown.has(w)) unknown.set(w, unknown.size + 1);
      add(on, name || text('stOther', { n: unknown.get(w) }), bytes, key, url);
    };
    try {
      for await (const [name, h] of (await navigator.storage.getDirectory()).entries()) {
        const key = 'opfs:' + name, game = storeName(key);
        if (game) jobs.push(opfsSize(h, true).catch(() => 0).then((bytes) => () => add('', game, bytes, key)));
      }
    } catch (e) {}
    try {
      for (const name of await caches.keys()) {
        const key = 'cache:' + name, shared = consoleStore(key), game = storeName(key);
        if (!shared && !game) continue;
        jobs.push(cached(name).catch(() => []).then((all) => () => {
          const bytes = all.reduce((n, x) => n + x[1], 0), base = shared && shared[0].exec(name)[1];
          if (!shared) add('', game, bytes, key);
          else if (!base) for (const [url, n] of all) addAt(url, shared[1], n, key, url);
          else if (game) add(shared[1], game, bytes, key);
          else addAt(base, shared[1], bytes, key);
        }));
      }
    } catch (e) {}
    for (const done of await Promise.all(jobs)) done();
    return [...games.values()].filter((g) => g.size > 0).sort((a, b) => b.size - a.size);
  }
  async function deletePart({ key, urls }) {
    if (!urls) return deleteStore(key);
    const cache = await caches.open(key.slice(6));
    for (const url of urls) await cache.delete(url);
  }
  async function deleteStore(key) {
    if (!storeName(key) && !consoleStore(key)) throw new Error('not a game data store');
    const name = key.slice(key.indexOf(':') + 1);
    if (key.startsWith('cache:')) { await caches.delete(name); return; }
    const root = await navigator.storage.getDirectory(), dir = await root.getDirectoryHandle(name), kids = [];
    for await (const kid of dir.keys()) kids.push(kid);
    if (!kids.some((k) => SAVES_IN.test(k))) { await root.removeEntry(name, { recursive: true }); return; }
    for (const k of kids) if (!SAVES_IN.test(k)) await dir.removeEntry(k, { recursive: true });
  }
  function storage(o) {
    const own = new Set(o.stores);
    try {
      const all = storeNames();
      for (const k of own) all[k] = o.name;
      if (PAGE) all['at:' + PAGE.toLowerCase()] = o.name;
      localStorage.setItem(NAMES, JSON.stringify(all));
    } catch (e) {}
    const make = (tag, cls, txt) => { const e = document.createElement(tag); e.className = cls || ''; if (txt) e.textContent = txt; return e; };
    const button = (cls, st, txt) => { const b = make('button', cls, txt); b.type = 'button'; b.dataset.act = 'storage'; b.dataset.st = st; return b; };
    const opened = new Set(), menu = () => document.querySelector('.pe-menu-main') || document.querySelector('#menu .modal');
    let panel = null, games = null, now = null, armed = null, busy = false, told = '', turn = 0, freed = 0;
    const used = () => (now.free === null ? text('stUsedS', { used: size(now.used) }) : text('stUsed', { used: size(now.used), free: size(now.free) }));
    // what the player must know: { text, tone, canKeep }; `short` for the menu's row
    function verdict(short) {
      const s = o.state ? o.state() : null;
      if (!s) return { text: now ? used() : '', tone: '' };   // downloaded as you play: nothing to make fit
      const need = size(s.need);
      if (s.state === 'kept') return { text: text('stKept', { need }), tone: 'ok' };
      if (s.state === 'loading') return { text: text('stLoading', { need }), tone: '' };
      if (s.why === 'blocked' || (!now && !short)) return { text: text(short ? 'stBlockedS' : 'stBlocked'), tone: 'warn', canKeep: true };
      // what a refused write really had (s.free, measured by the page) and what was deleted since; else the browser's figure
      const free = s.free != null ? s.free + freed : now ? now.free : null;
      if (free === null) return { text: text('stRoomS', { need }), tone: 'warn', canKeep: true };
      const lack = s.need - free, v = { need, free: size(free), lack: size(lack) };
      if (lack > 0) return { text: text(short ? 'stShortS' : 'stShort', v), tone: 'warn' };
      return { text: text(short ? 'stRoomS' : 'stRoom', v), tone: 'warn', canKeep: true };
    }
    function paintRows() {
      const v = verdict(true);
      for (const row of document.querySelectorAll('.pe-st-open')) {
        const label = make('span', 'pe-st-label');
        label.append(make('span', '', text('storage')), make('small', v.tone, v.text));
        row.replaceChildren(label);
      }
    }
    async function paint() {
      paintRows();
      const mine = ++turn, r = await room();
      if (mine !== turn) return;
      now = r;
      paintRows();
    }
    function draw() {
      if (!panel) return;
      const v = verdict(false), head = make('div', 'pe-st-head'), top = make('div', 'pe-st-top'), list = make('div', 'pe-st-list');
      head.append(make('h2', '', text('storage')), button('btn f', 'back', text('stBack')));
      if (o.state) top.append(make('p', v.tone, v.text));
      if (now) {
        if (now.free !== null) {
          const bar = make('div', 'pe-st-bar'), fill = make('i');
          fill.style.width = (100 * now.used / ((now.used + now.free) || 1)).toFixed(1) + '%';
          bar.append(fill);
          top.append(bar);
        }
        top.append(make('small', '', used()));
      }
      if (v.canKeep && o.keep) {
        const k = button('btn is-primary f', 'keep', text(busy ? 'stWorking' : 'stKeep', { need: size(o.state().need) }));
        k.disabled = busy;
        top.append(k);
      }
      if (told) { const p = make('p', 'warn', told); p.setAttribute('role', 'status'); top.append(p); }
      const line = (name, bytes, last, into) => {
        const l = make('div', 'pe-st-game');
        l.append(make('b', '', name), make('span', '', size(bytes)));
        if (last) l.append(last);
        (into || list).append(l);
      };
      const game = (g, into) => {
        if (g.name === o.name || g.parts.some((p) => own.has(p.key))) return line(g.name, g.size, make('em', '', text('stPlaying')), into);
        const d = button('btn f', 'del', text('stDelete'));
        d.dataset.i = games.indexOf(g);
        d.disabled = busy;
        line(g.name, g.size, d, into);
      };
      if (!games) list.append(make('p', '', text('stReading')));
      else {
        // a console is one line that opens on its games; the others are lines of their own; the biggest first
        const rows = games.filter((g) => !g.on).map((g) => ({ size: g.size, g }));
        for (const on of new Set(games.map((g) => g.on).filter(Boolean))) { const of = games.filter((g) => g.on === on); rows.push({ size: of.reduce((a, g) => a + g.size, 0), on, of }); }
        for (const r of rows.sort((a, b) => b.size - a.size)) {
          if (r.g) { game(r.g); continue; }
          const b = button('pe-st-game pe-st-console f', 'open', ''), kids = make('div', 'pe-st-kids');
          b.dataset.on = r.on;
          b.append(make('b', '', r.on), make('span', '', size(r.size)), make('em', '', text('stCount', { n: r.of.length })));
          b.setAttribute('aria-expanded', String(opened.has(r.on)));
          kids.hidden = !opened.has(r.on);
          b.peKids = kids;
          r.of.forEach((g) => game(g, kids));
          list.append(b, kids);
        }
        const rest = now ? now.used - games.reduce((a, g) => a + g.size, 0) : 0;
        if (!games.length) list.append(make('p', '', text('stNone')));
        if (rest > 1e6) line(text('stRest'), rest);
      }
      armed = null;
      panel.replaceChildren(head, top, list, make('small', 'pe-st-note', text('stNote')));
    }
    async function read() {
      const p = panel, [g, r] = await Promise.all([inTime(storedGames(), 20000, []), room()]);
      now = r;
      paintRows();
      if (!panel || p !== panel) return;
      games = g;
      draw();
      if (o.focus) o.focus();
    }
    function open() {
      const main = menu();
      if (panel || !main) return;
      games = null;
      told = '';
      panel = make('div', 'pe-store');
      main.append(panel);
      main.classList.add('pe-st-on');
      draw();
      if (o.focus) o.focus();
      return read();
    }
    function close() {
      if (!panel) return false;
      menu().classList.remove('pe-st-on');
      panel.remove();
      panel = null;
      return true;
    }
    async function work(job) {
      if (busy) return;
      busy = true;
      told = '';
      draw();
      try { await job(); } catch (e) { console.warn('storage:', (e && e.name) || e); told = text('stBusy'); }
      busy = false;
      await read();
    }
    return {
      paint, close,
      act(el) {
        const st = el.dataset.st;
        if (!st) return open();
        if (st === 'back') { close(); if (o.focus) o.focus(); return; }
        if (st === 'open') {   // in place: the focus stays on the line
          const on = el.dataset.on, show = !opened.has(on);
          if (show) opened.add(on); else opened.delete(on);
          el.setAttribute('aria-expanded', String(show));
          el.peKids.hidden = !show;
          return;
        }
        if (st === 'keep') return work(async () => { const ok = await o.keep(); freed = 0; if (!ok) told = text('stKeepNo'); });
        const g = games && games[el.dataset.i];
        if (!g) return;
        // asked twice, on the same button: the first press only arms it
        if (armed !== el) {
          if (armed) { armed.textContent = text('stDelete'); armed.classList.remove('pe-st-sure'); }
          armed = el;
          el.textContent = text('stSure', { size: size(g.size) });
          el.classList.add('pe-st-sure');
          return;
        }
        return work(async () => { for (const p of g.parts) await deletePart(p); freed += g.size; });
      },
    };
  }

  // ---------- the menu on the launch page (docs/10 § Menu on the launch page)
  // Before Play there is no paused game: pe_page.css hides every row that needs one, and two rows replace Resume.
  function launchMenu() {
    const root = document.documentElement, title = document.querySelector('#title, #overlay'), resume = document.querySelector('#menu [data-act="resume"]');
    const button = (cls, act, txt) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; if (act) b.dataset.act = act; b.textContent = txt || ''; return b; };
    const shut = button('btn is-primary f pe-launch-only', ''), leave = button('row act f pe-launch-only', 'leave');
    const open = button('btn is-icon f pe-launch-menu', 'menu', '☰');
    open.setAttribute('aria-label', 'Menu');
    title.append(open);
    resume.before(shut);
    resume.parentNode.append(leave);
    return {
      on: false,
      set(on) {
        this.on = on;
        root.classList.toggle('pe-at-launch', on);
        // an act only while it shows: the shared cloud script looks for the page's own Resume
        if (on) shut.dataset.act = 'resume'; else delete shut.dataset.act;
        shut.textContent = text('menuClose');
        leave.textContent = text('menuLeave');
        // a page that frames the game has its own way out (Big Picture's Quit row)
        leave.hidden = window.parent !== window || history.length < 2;
      },
      leave() { history.back(); },
    };
  }

  // ---------- buttons over the game that the player can drag (docs/10 § Movable buttons)
  // More than 10 px moves it, less is the usual click. Its place is kept per screen shape as shares of the screen, from the
  // nearer side: a button that widens (the cloud's) stays inside.
  function floatButton(el, name) {
    const key = () => 'pe-at:' + name + ':' + (innerWidth > innerHeight ? 'wide' : 'tall');
    let drag = null, dragged = false;
    const width = () => el.offsetWidth || 64, height = () => el.offsetHeight || 64;   // 64: not shown yet
    const inside = (v, max) => Math.max(0, Math.min(max, v));
    function put(side, gap, top) {
      const g = inside(gap, innerWidth - width()) + 'px';
      el.style.left = side === 'R' ? 'auto' : g;
      el.style.right = side === 'R' ? g : 'auto';
      el.style.top = inside(top, innerHeight - height()) + 'px';
    }
    function saved() {
      try {
        const m = /^([LR]),([\d.]+),([\d.]+)$/.exec(localStorage.getItem(key()) || '');
        if (m) return m.slice(1);
        const old = /^([\d.]+),([\d.]+)$/.exec(localStorage.getItem('ps2web-' + key().slice(6).replace(':', '-at-')) || '');   // the PS2 page's, before 2026-12-19
        return old && ['L', old[1], old[2]];
      } catch (e) { return null; }
    }
    function restore() {
      if (drag && drag.moved) return;
      const at = saved();
      if (at) put(at[0], at[1] * innerWidth, at[2] * innerHeight);
      else el.style.left = el.style.right = el.style.top = '';   // the page's own place
    }
    el.style.touchAction = 'none';   // else the browser takes the finger to scroll
    el.addEventListener('pointerdown', (e) => {
      if (drag || e.button) return;
      dragged = false;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: el.offsetLeft, top: el.offsetTop, moved: false };
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 10) return;
      drag.moved = dragged = true;
      put('L', drag.left + dx, drag.top + dy);
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      if (!moved) return;
      const left = el.offsetLeft, right = innerWidth - left - width(), side = right < left ? 'R' : 'L';
      try { localStorage.setItem(key(), [side, (Math.max(0, side === 'R' ? right : left) / innerWidth).toFixed(4), (el.offsetTop / innerHeight).toFixed(4)].join()); } catch (err) {}
      put(side, side === 'R' ? right : left, el.offsetTop);
      setTimeout(() => { dragged = false; }, 100);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    // the click that ends a drag does not open the menu
    el.addEventListener('click', (e) => { if (dragged) { dragged = false; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
    addEventListener('resize', restore);
    restore();
  }
  // The page's menu button, and the cloud saves one that the site's shared script adds beside it later.
  function floatPageButtons() {
    const menu = document.getElementById('menu-button');
    if (!menu) return;
    floatButton(menu, 'menu');
    const cloud = () => { const el = document.getElementById('cloud-button'); if (el) floatButton(el, 'cloud'); return !!el; };
    if (cloud()) return;
    const watch = new MutationObserver(() => { if (cloud()) watch.disconnect(); });
    watch.observe(menu.parentNode, { childList: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', floatPageButtons);
  else floatPageButtons();

  window.PEPage = { HANDHELD, APPLE_MOBILE, setLang: (l) => { lang = TX[l] ? l : 'en'; if (window.PEControls) PEControls.setLang(l); }, text, clean, lastError, book, logs, exportLogs, bootError, pill, storage, launchMenu, floatButton,
    touchStrings: () => Object.assign({}, TX.en.tc, (TX[lang] || TX.en).tc) };
})();
