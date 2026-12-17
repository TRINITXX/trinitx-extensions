// Fenetre PiP « Document » pour Twitch : la <video> de la page y est deplacee,
// avec une barre (pause, son, volume, chat) et le chat sous la video. Choix
// d'Alexis du 31/10/2026 : afficher le chat ne
// touche jamais a la taille de la fenetre (la video retrecit, bandes noires),
// et le chat n'est jamais par-dessus la video.
// Le PiP video natif de Chrome n'accepte ni bouton ni texte : d'ou ce mode.
// Injecte a la demande par background.js (frame du haut), apres twitch-chat.js.
// background.js appelle open() avec un faux geste (chrome.debugger) ; fermer
// passe par documentPictureInPicture.window.close() -> pagehide -> unmount().
//
// Aussi enregistre comme content script du module PiP sur twitch.tv : le
// bouton PiP de BTTV ouvre la fenetre maison sans PiP natif (player.js, monde
// MAIN, detourne son appel : evenement trinitx-pip-request), et un PiP natif
// ouvert autrement est remplace (enterpictureinpicture, en bas).
//
// Taille et position : la page ne peut pas deplacer sa fenetre PiP (moveBy y
// est ignore). background.js le fait par chrome.windows (message
// doc-pip-bounds), qui voit la fenetre PiP. Regles de Chrome (verifiees dans
// son code et mesurees, Chrome 156) :
// - a la main, la fenetre va jusqu'a 80 % de la largeur et de la hauteur de
//   l'ecran ;
// - par programme, elle peut toujours retrecir ou bouger, mais ne grandit
//   que jusqu'a 25 % de la surface de l'ecran (au-dela, Chrome la reduit) :
//   l'epingle ne ramene une place plus grande que depuis une fenetre plus
//   grande. Aucun recalage automatique : la taille est celle qu'Alexis donne.
// Double-clic sur la video : la fenetre passe a ce plafond de 80 %, centree
// sur l'ecran ; double-clic encore : retour a la place d'avant (Alexis, 05/11/2026).
// Rediffusion : barre de temps et sauts de 10 s, par deux boutons et par les
// fleches du clavier (Alexis, 17/12/2026), voir enableSeek.
(() => {
  // Extension rechargee : l'ancien script reste dans la page, sans acces a
  // chrome.* ; le nouveau prend sa place au lieu de s'effacer devant lui.
  if (window.__trinitxDocPip && window.__trinitxDocPip.isAlive && window.__trinitxDocPip.isAlive()) return;

  const CHAT_KEY = "pipChatVisible"; // chrome.storage.local : chat affiche ?
  // chrome.storage.local : place retenue { left, top, width, height }. Cle
  // renouvelee le 31/10/2026 au soir pour que la nouvelle place par defaut
  // passe devant une ancienne retenue au clic droit ("pipLayout", ignoree).
  const LAYOUT_KEY = "pipLayout2";
  // Place de la fenetre d'Alexis le 31/10/2026 au soir (ecran 4K a 300 %), en
  // unites de chrome.windows : son rectangle Windows (2385, 321, 1458 x 1731
  // px) moins le decalage du cadre (24 px en haut). Valable tant qu'il n'en a
  // pas retenu une autre (clic droit sur le bouton). LAYOUT_KEY, DEFAULT_LAYOUT
  // et validLayout ont une copie dans background.js (x.com reprend cette place).
  const DEFAULT_LAYOUT = { left: 795, top: 99, width: 486, height: 577 };
  const CHAT_SHARE = 0.35; // part de la hauteur de la fenetre prise par le chat
  // Taille maximale d'une fenetre PiP : 80 % de l'ecran en largeur et en
  // hauteur (code de Chrome). Au plafond en largeur, le chat se cache s'il
  // prive la video de hauteur, et revient quand la fenetre retrecit (Alexis, 31/10).
  const MAX_WINDOW_RATIO = 0.8;
  const MAX_TOLERANCE = 8; // px
  const OPEN_W = 480; // largeur a l'ouverture (px)
  const RATIO = 16 / 9;
  const DRAG_THRESHOLD = 4; // px avant qu'un appui sur la video devienne un deplacement
  const DOUBLE_CLICK_MS = 500; // delai de double-clic par defaut de Windows
  const SKIP_S = 10; // saut des boutons et des fleches (s)
  const SEEK_CHAIN_MS = 1000; // sauts enchaines : le suivant part du moment vise
  const REPEAT_MS = 200; // fleche maintenue : cadence des sauts
  const DURATION_MS = 5000; // relecture de la duree (rediffusion encore en cours)
  const POLL_MS = 5000; // suivi de la chaine (raid, navigation)
  const OPEN_ATTR = "data-trinitx-doc-pip"; // sur <html> : lu par player.js (monde MAIN)
  const NATIVE_ATTR = "data-trinitx-native-pip"; // sur <html> : repli natif voulu par background.js
  const READY_ATTR = "data-trinitx-pip-ready"; // sur <html> : player.js peut detourner le PiP natif

  // Premiers segments d'URL qui ne sont pas une chaine.
  const NOT_CHANNEL = new Set([
    "directory", "settings", "subscriptions", "inventory", "wallet", "drops",
    "search", "downloads", "jobs", "p", "turbo", "friends", "following",
    "messages", "payments", "prime", "store", "team", "u", "user", "login",
    "signup", "event", "collections",
  ]);

  const STYLE = `
    html, body { margin: 0; height: 100%; overflow: hidden; background: #000; color: #efeff1;
      font-family: Inter, "Segoe UI", system-ui, sans-serif; }
    body { display: flex; flex-direction: column; }
    .stage { position: relative; flex: 1 1 auto; min-height: 0; background: #000; overflow: hidden;
      cursor: grab; touch-action: none; user-select: none; }
    .stage.dragging { cursor: grabbing; }
    /* contain : jamais d'image rognee, des bandes noires si la place n'est pas en 16/9. */
    .stage video { position: absolute !important; inset: 0 !important; width: 100% !important;
      height: 100% !important; object-fit: contain !important; }
    .bar { position: absolute; left: 0; right: 0; bottom: 0; z-index: 2; display: flex; align-items: center;
      gap: 6px; padding: 28px 10px 8px; background: linear-gradient(transparent, rgba(0,0,0,.75));
      opacity: 0; transition: opacity .15s; cursor: default; }
    .stage:hover .bar, .stage.paused .bar { opacity: 1; }
    .stage.dragging .bar { opacity: 0; }
    .bar .sp { flex: 1; }
    .bar button { display: flex; align-items: center; gap: 6px; height: 30px; padding: 0 8px;
      border: 0; border-radius: 6px; background: transparent; color: #fff; cursor: pointer;
      font-family: inherit; font-size: 12px; font-weight: 600; }
    .bar button:hover { background: rgba(255,255,255,.15); }
    .bar button.on, .bar button.on:hover { background: #9147ff; }
    .bar button.saved, .bar button.saved:hover { background: #00a86b; }
    .bar button[hidden] { display: none; }
    .bar svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2;
      stroke-linecap: round; stroke-linejoin: round; }
    .bar input[type=range] { width: 80px; margin: 0; accent-color: #9147ff; cursor: pointer; }
    .bar input[hidden] { display: none; }
    .bar button.skip { gap: 2px; padding: 0 6px; }
    /* Rediffusion : barre de temps sur sa propre rangee, position a gauche et
       duree a droite, boutons inchanges en dessous (Alexis, 17/12/2026). */
    .bar.vod { flex-wrap: wrap; row-gap: 2px; padding-top: 36px; }
    .seekrow { flex: 0 0 100%; display: flex; align-items: center; gap: 8px; }
    .seekrow[hidden] { display: none; }
    .time { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .time.dur { color: #adadb8; }
    .seek { position: relative; flex: 1 1 auto; height: 14px; display: flex; align-items: center; cursor: pointer; }
    .seek .track { position: relative; width: 100%; height: 4px; border-radius: 2px; background: rgba(255,255,255,.28); }
    .seek:hover .track, .stage.seeking .seek .track { height: 6px; }
    .seek .buf, .seek .fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 2px; }
    .seek .buf { background: rgba(255,255,255,.45); }
    .seek .fill { background: #9147ff; }
    .seek .knob { position: absolute; top: 50%; width: 12px; height: 12px; margin: -6px 0 0 -6px;
      border-radius: 50%; background: #fff; box-shadow: 0 0 0 2px #9147ff; opacity: 0; }
    .seek .tip { position: absolute; bottom: 18px; transform: translateX(-50%); padding: 2px 6px;
      border-radius: 4px; background: rgba(0,0,0,.85); font-size: 11px; font-weight: 600;
      font-variant-numeric: tabular-nums; white-space: nowrap; pointer-events: none; opacity: 0; }
    .seek:hover .knob, .seek:hover .tip, .stage.seeking .knob, .stage.seeking .tip { opacity: 1; }
    .stage.seeking .bar { opacity: 1; }
    /* Chat sous la video, sa hauteur suit la fenetre. */
    /* Chat affiche : la video prend toute la largeur en 16/9, au plus
       65 % de la hauteur, et le chat tout le reste. Une fenetre plus
       haute que la video agrandit le chat, jamais de bandes en haut et en bas
       (Alexis, 31/10/2026) ; trop basse, des bandes sur les cotes seulement. */
    body.chat-on .stage { flex: 0 0 auto; width: 100%; aspect-ratio: 16 / 9;
      max-height: ${Math.round((1 - CHAT_SHARE) * 100)}%; }
    .band { flex: 1 1 0; min-height: 0; border-top: 1px solid #2f2f35;
      background: #18181b; }
    .band[hidden] { display: none; }
    .list { height: 100%; box-sizing: border-box; overflow-y: auto; padding: 6px 10px;
      font-size: 13px; line-height: 1.45; overflow-wrap: anywhere;
      text-shadow: 0 1px 2px rgba(0,0,0,.9), 0 0 4px rgba(0,0,0,.6);
      scrollbar-width: thin; scrollbar-color: #3a3a3d transparent; }
    .line { padding: 1px 0; }
    .line b { font-weight: 700; }
    .line.sys { color: #adadb8; font-style: italic; }
    /* Message d'origine d'une reponse : en entier, sur plusieurs lignes (Alexis, 04/11/2026). */
    .line .reply { display: flex; align-items: flex-start; gap: 4px; min-width: 0;
      font-size: 11.5px; color: #adadb8; text-shadow: none; }
    .line .reply span { min-width: 0; }
    .line .reply svg { flex: none; width: 13px; height: 13px; margin-top: 2px; fill: none; stroke: currentColor;
      stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .line .reply .emote { height: 1.6em; margin: -0.3em 0; }
    .mention { font-weight: 700; }
    /* Pseudo surligne dans 7TV : son rendu (fond teinte, barres de cote, couleur et
       opacite de ses reglages, posees par twitch-chat.js). */
    .line.hl { margin: 1px -10px; padding: 3px 7px; border: solid var(--hl); border-width: 0 3px;
      background: var(--hl-dim); }
    .line.hl-flat { border-color: transparent; }
    .badge { width: 18px; height: 18px; vertical-align: middle; margin: -3px 3px 0 0; }
    .emote { height: 1.9em; vertical-align: middle; margin: -0.35em 0; }
  `;

  // Icones (traces Lucide), construites sans innerHTML.
  const ICONS = {
    pause: [["rect", { x: 6, y: 4, width: 4, height: 16, rx: 1 }], ["rect", { x: 14, y: 4, width: 4, height: 16, rx: 1 }]],
    play: [["polygon", { points: "6 3 20 12 6 21 6 3" }]],
    chat: [["path", { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" }]],
    back: [["path", { d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }], ["path", { d: "M3 3v5h5" }]],
    fwd: [["path", { d: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" }], ["path", { d: "M21 3v5h-5" }]],
    pin: [
      ["path", { d: "M12 17v5" }],
      ["path", { d: "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" }],
    ],
    volume: [
      ["polygon", { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5" }],
      ["path", { d: "M15.54 8.46a5 5 0 0 1 0 7.07" }],
      ["path", { d: "M19.07 4.93a10 10 0 0 1 0 14.14" }],
    ],
    muted: [
      ["polygon", { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5" }],
      ["line", { x1: 22, y1: 9, x2: 16, y2: 15 }],
      ["line", { x1: 16, y1: 9, x2: 22, y2: 15 }],
    ],
  };

  let state = null;

  function icon(doc, name) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    for (const [tag, attrs] of ICONS[name]) {
      const node = doc.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
      svg.append(node);
    }
    return svg;
  }

  function button(doc, cls, iconName, label) {
    const b = doc.createElement("button");
    b.type = "button";
    b.className = cls;
    b.append(icon(doc, iconName));
    if (label) b.append(label);
    return b;
  }

  // Ce que joue la page : une chaine en direct, une rediffusion (id de la
  // video), ou autre chose (repertoire : le mini-lecteur garde la precedente).
  // subPage : /foo/videos, /foo/about... comptent pour la chaine foo (a
  // l'ouverture seulement, faute de mieux).
  function readPage(subPage = false) {
    const none = { channel: null, vod: null };
    if (!/^(www\.|m\.)?twitch\.tv$/.test(location.hostname)) return none;
    const parts = location.pathname.split("/").filter(Boolean);
    let name = (parts[0] || "").toLowerCase();
    if (name === "videos") return /^\d+$/.test(parts[1] || "") ? { channel: null, vod: parts[1] } : none;
    if ((name === "popout" || name === "moderator") && parts[1]) name = parts[1].toLowerCase();
    // /foo/videos, /foo/about... en cours de route : le mini-lecteur joue
    // encore la video d'avant (une rediffusion, ou le direct d'une autre
    // chaine), pas foo. Le chat ne change pas.
    else if (parts.length > 1 && !subPage) return none;
    if (NOT_CHANNEL.has(name) || !/^[a-z0-9_]{2,25}$/.test(name)) return none;
    return { channel: name, vod: null };
  }

  // Source du chat : "live:<chaine>", "vod:<id>", ou null (pas de chat).
  function chatSource(page) {
    if (page.vod) return "vod:" + page.vod;
    return page.channel ? "live:" + page.channel : null;
  }

  function pickVideo() {
    const vids = Array.from(document.querySelectorAll("video")).filter(
      (v) => !v.disablePictureInPicture && v.readyState > 0,
    );
    vids.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight);
    return vids[0] || null;
  }

  // Deplace / redimensionne la fenetre PiP par background.js (chrome.windows).
  // hint : bornes actuelles, pour reconnaitre la fenetre parmi celles de Chrome.
  // native : passer par le programme Windows (native-host/), seul capable
  // d'agrandir la fenetre au-dela du plafond de Chrome (epingle).
  function setBounds(win, bounds, native = false) {
    const hint = { left: win.screenX, top: win.screenY, width: win.outerWidth, height: win.outerHeight };
    const msg = { type: "doc-pip-bounds", bounds, hint, native, dpr: win.devicePixelRatio };
    chrome.runtime.sendMessage(msg).catch((e) => {
      console.warn("[DocPiP] fenetre non deplacee:", e.message);
    });
  }

  // Rend le clavier a la fenetre du dessous (onglet Chrome ou autre appli).
  // Sinon Ctrl+W, que Chrome reserve et qu'aucune page ne peut bloquer,
  // fermerait la fenetre PiP au lieu de l'onglet (Alexis, 31/10/2026).
  function releaseFocus(win) {
    const hint = { left: win.screenX, top: win.screenY, width: win.outerWidth, height: win.outerHeight };
    chrome.runtime.sendMessage({ type: "doc-pip-blur", hint }).catch(() => {});
  }

  // Apres un clic, la fenetre garde le clavier tant que la souris est dessus
  // (fleches de la rediffusion, Alexis 17/12/2026). Il repart a la fenetre du
  // dessous quand la souris sort, et des que Ctrl est appuye : Ctrl+W ferme
  // alors l'onglet du dessous, jamais la fenetre PiP.
  function keepFocusWhileHovered(s) {
    const { win } = s;
    const doc = win.document;
    const release = () => {
      if (doc.hasFocus()) releaseFocus(win);
    };
    const opts = { capture: true, signal: s.events.signal };
    doc.addEventListener("keydown", (e) => {
      if (e.key === "Control" || e.ctrlKey) release();
    }, opts);
    doc.documentElement.addEventListener("mouseleave", release, { signal: s.events.signal });
    // Un bouton clique ne garde pas le clavier : Espace le relancerait.
    doc.addEventListener("mousedown", (e) => {
      if (typeof e.target.closest === "function" && e.target.closest("button")) e.preventDefault();
    }, opts);
    // Bouton relache hors de la fenetre (glisser sur la barre de temps) : la
    // souris etait capturee, la sortie n'a peut-etre pas ete vue.
    doc.addEventListener("pointerup", (e) => {
      const out = e.clientX < 0 || e.clientY < 0 || e.clientX >= win.innerWidth || e.clientY >= win.innerHeight;
      if (out) win.setTimeout(release, 0);
    }, opts);
  }

  function startChat(s) {
    if (s.chat) s.chat.stop(); // raid : sinon l'ancien chat tourne encore
    s.list.textContent = "";
    const api = window.__trinitxTwitchChat;
    s.chat = s.page.vod ? api.createVod(s.list, s.page.vod, s.video) : api.create(s.list, s.page.channel);
  }

  function stopChat(s, message) {
    if (s.chat) s.chat.stop();
    s.chat = null;
    s.list.textContent = "";
    if (message) {
      const line = s.win.document.createElement("div");
      line.className = "line sys";
      line.textContent = message;
      s.list.append(line);
    }
  }

  // Afficher le chat ne change jamais la taille de la fenetre : la video
  // retrecit au-dessus du chat (bandes noires).
  function setChat(on) {
    const s = state;
    if (!s || on === s.chatOn) return;
    s.chatOn = on;
    s.chatBtn.classList.toggle("on", on);
    if (on && !s.chat && s.source) startChat(s);
    showChatIfRoom(s);
  }

  // Le chat (toujours connecte) se cache seulement quand la fenetre est au
  // plafond de Chrome en largeur (la video ne peut plus s'elargir) et qu'il
  // prive la video de hauteur. Agrandir la fenetre en hauteur seule ne le
  // cache jamais : c'est lui qui grandit (Alexis, 31/10/2026).
  function chatSqueezesVideo(win) {
    const atMaxWidth = win.outerWidth >= win.screen.width * MAX_WINDOW_RATIO - MAX_TOLERANCE;
    const videoRoom = win.innerHeight * (1 - CHAT_SHARE);
    return atMaxWidth && videoRoom < win.innerWidth / RATIO - 2;
  }

  function showChatIfRoom(s) {
    const show = s.chatOn && !chatSqueezesVideo(s.win);
    if (show === !s.band.hidden) return;
    s.band.hidden = !show;
    s.win.document.body.classList.toggle("chat-on", show);
    if (show && s.chat) s.chat.scrollToEnd();
  }

  // La taille de la fenetre est celle qu'Alexis lui donne : aucun recalage
  // automatique apres un redimensionnement (il changeait sa taille, 31/10/2026).
  // La mise en page (chat qui prend le surplus, bandes sur les cotes) suffit.
  function onResize() {
    const s = state;
    if (s) showChatIfRoom(s);
  }

  // Appui sur la video puis glisser : la fenetre suit la souris (une demande
  // par image). Les boutons de la barre gardent leur clic.
  function enableDrag(s) {
    const { win, stage } = s;
    let drag = null;
    const send = () => {
      drag.raf = 0;
      if (drag.next) setBounds(win, drag.next);
    };
    const end = () => {
      if (!drag) return;
      if (drag.raf) win.cancelAnimationFrame(drag.raf);
      if (drag.moved && drag.next) setBounds(win, drag.next);
      drag = null;
      stage.classList.remove("dragging");
    };
    const up = (e) => {
      if (drag && !drag.moved) onVideoClick(s, e);
      end();
    };
    const opts = { signal: s.events.signal };
    stage.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest(".bar")) return;
      drag = { x: e.screenX, y: e.screenY, left: win.screenX, top: win.screenY, moved: false, next: null, raf: 0 };
      stage.setPointerCapture(e.pointerId);
    }, opts);
    stage.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.screenX - drag.x;
      const dy = e.screenY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      stage.classList.add("dragging");
      drag.next = { left: Math.round(drag.left + dx), top: Math.round(drag.top + dy) };
      if (!drag.raf) drag.raf = win.requestAnimationFrame(send);
    }, opts);
    stage.addEventListener("pointerup", up, opts);
    stage.addEventListener("pointercancel", end, opts);
    stage.addEventListener("lostpointercapture", end, opts);
  }

  // Muet = son de l'onglet (comme Ctrl+Shift+2 et l'audio solo Twitch), tenu
  // par background.js, qui previent aussi des changements (doc-pip-muted).
  // Volume = celui du lecteur Twitch, regle par player.js (monde MAIN).
  function enableSound(s, muteBtn, volume) {
    const doc = s.win.document;
    s.showMuted = (muted) => {
      s.muted = muted;
      muteBtn.replaceChildren(icon(doc, muted ? "muted" : "volume"));
    };
    const setPlayerVolume = (v) =>
      document.dispatchEvent(new CustomEvent("trinitx-pip-volume", { detail: v }));
    // Demande l'etat voulu, jamais « inverser » : deux demandes rapprochees
    // (double clic, rafale du curseur) donnent le meme resultat.
    const setMuted = async (muted) => {
      s.muted = muted; // les demandes suivantes partent deja du nouvel etat
      const r = await chrome.runtime.sendMessage({ type: "doc-pip-mute", muted });
      if (state !== s) return;
      if (!r) {
        s.muted = !muted; // refuse : l'onglet n'a pas change
        return;
      }
      s.showMuted(r.muted);
      if (r.muted) return;
      if (Number(volume.value) === 0) volume.value = "0.5";
      setPlayerVolume(Number(volume.value)); // leve aussi le muet du lecteur
    };
    muteBtn.addEventListener("click", () => {
      setMuted(!s.muted).catch((e) => console.warn("[DocPiP] muet impossible:", e.message));
    });
    volume.addEventListener("input", () => {
      const v = Number(volume.value);
      setPlayerVolume(v);
      if (v > 0 && s.muted) {
        setMuted(false).catch((e) => console.warn("[DocPiP] son non remis:", e.message));
      }
    });
    s.video.addEventListener("volumechange", () => {
      if (doc.activeElement !== volume) volume.value = String(s.video.volume);
    }, { signal: s.events.signal });
    chrome.runtime
      .sendMessage({ type: "doc-pip-mute-state" })
      .then((r) => r && state === s && s.showMuted(r.muted))
      .catch(() => {});
  }

  // Duree de la video, demandee au lecteur (player.js, monde MAIN), qui
  // repond tout de suite par un autre evenement. NaN : direct (duree
  // infinie), ou pas de reponse (copie de player.js d'avant un rechargement).
  function readDuration() {
    let d = NaN;
    const onValue = (e) => {
      d = Number(e.detail);
    };
    document.addEventListener("trinitx-pip-duration-value", onValue);
    try {
      document.dispatchEvent(new CustomEvent("trinitx-pip-duration"));
    } finally {
      document.removeEventListener("trinitx-pip-duration-value", onValue);
    }
    return Number.isFinite(d) && d > 0 ? d : NaN;
  }

  function formatTime(t, long) {
    const n = Math.max(0, Math.floor(t));
    const m = Math.floor((n % 3600) / 60);
    const sec = String(n % 60).padStart(2, "0");
    return long ? `${Math.floor(n / 3600)}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
  }

  // Fin de la partie chargee autour de la position.
  function bufferedEnd(video) {
    const t = video.currentTime;
    const b = video.buffered;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 1 && t <= b.end(i)) return b.end(i);
    return t;
  }

  function seekBar(doc) {
    const el = (tag, cls) => {
      const node = doc.createElement(tag);
      node.className = cls;
      return node;
    };
    const row = el("div", "seekrow");
    const pos = el("span", "time pos");
    const dur = el("span", "time dur");
    const seek = el("div", "seek");
    const track = el("div", "track");
    const buf = el("div", "buf");
    const fill = el("div", "fill");
    const knob = el("div", "knob");
    const tip = el("div", "tip");
    track.append(buf, fill, knob);
    seek.append(track, tip);
    row.append(pos, seek, dur);
    row.hidden = true;
    return { row, pos, dur, seek, track, buf, fill, knob, tip };
  }

  // Rediffusion : barre de temps (un appui ou un glisser y choisit le moment,
  // le saut part au relachement), boutons et fleches qui reculent ou avancent
  // de 10 s. Saut et duree par le lecteur (player.js) : la <video> de Twitch
  // annonce 2^30 s. Position = currentTime de la <video> (egal a celle du
  // lecteur, mesure). Direct, ou player.js muet : tout reste cache.
  function enableSeek(s, ui) {
    const { video, stage } = s;
    const opts = { signal: s.events.signal };
    let duration = NaN;
    let readAt = 0;
    let preview = null; // fraction visee pendant un appui sur la barre
    let pending = null; // { t, at } : dernier saut demande
    const canSeek = () => Number.isFinite(duration);
    const long = () => duration >= 3600;
    const pct = (t) => `${Math.min(100, Math.max(0, (t / duration) * 100))}%`;

    const paint = () => {
      if (!canSeek()) return;
      const t = preview != null ? preview * duration : video.currentTime;
      ui.pos.textContent = formatTime(t, long());
      ui.dur.textContent = formatTime(duration, long());
      ui.fill.style.width = pct(t);
      ui.knob.style.left = pct(t);
      ui.buf.style.width = pct(bufferedEnd(video));
    };
    const refresh = () => {
      readAt = Date.now();
      duration = readDuration();
      const on = canSeek();
      ui.row.hidden = ui.back.hidden = ui.fwd.hidden = !on;
      ui.bar.classList.toggle("vod", on);
      paint();
    };

    // Par le lecteur ; sans reponse de player.js, la <video> directement.
    const seekTo = (t) => {
      const target = Math.min(Math.max(0, t), Math.max(0, duration - 1));
      if (!Number.isFinite(target)) return; // duree perdue pendant un appui sur la barre
      pending = { t: target, at: Date.now() };
      const ev = new CustomEvent("trinitx-pip-seek", { detail: target, cancelable: true });
      if (document.dispatchEvent(ev)) video.currentTime = target;
    };
    // Plusieurs appuis rapproches s'additionnent, meme si le lecteur n'a pas
    // encore fini le saut d'avant.
    const skip = (delta) => {
      if (!canSeek()) return;
      const chained = pending && Date.now() - pending.at < SEEK_CHAIN_MS;
      seekTo((chained ? pending.t : video.currentTime) + delta);
    };

    const fractionAt = (e) => {
      const r = ui.track.getBoundingClientRect();
      return r.width ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : 0;
    };
    const showTip = (f) => {
      ui.tip.textContent = formatTime(f * duration, long());
      ui.tip.style.left = `${f * 100}%`;
    };
    const endPreview = (commit) => {
      if (preview == null) return;
      const f = preview;
      preview = null;
      stage.classList.remove("seeking");
      if (commit) seekTo(f * duration);
      paint();
    };
    ui.seek.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !canSeek()) return;
      ui.seek.setPointerCapture(e.pointerId);
      preview = fractionAt(e);
      stage.classList.add("seeking");
      showTip(preview);
      paint();
    }, opts);
    ui.seek.addEventListener("pointermove", (e) => {
      if (!canSeek()) return;
      const f = fractionAt(e);
      showTip(f);
      if (preview == null) return;
      preview = f;
      paint();
    }, opts);
    ui.seek.addEventListener("pointerup", () => endPreview(true), opts);
    ui.seek.addEventListener("pointercancel", () => endPreview(false), opts);
    ui.seek.addEventListener("lostpointercapture", () => endPreview(false), opts);

    ui.back.addEventListener("click", () => skip(-SKIP_S), opts);
    ui.fwd.addEventListener("click", () => skip(SKIP_S), opts);
    // Capture : le curseur de volume, s'il a le clavier, ne bouge pas.
    // Fleche maintenue : un saut tous les REPEAT_MS au plus, pas un par
    // repetition du clavier (chaque grand saut relance le chat de la rediffusion).
    let repeatAt = 0;
    s.win.document.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || !canSeek()) return;
      e.preventDefault();
      if (e.repeat && Date.now() - repeatAt < REPEAT_MS) return;
      repeatAt = Date.now();
      skip(e.key === "ArrowLeft" ? -SKIP_S : SKIP_S);
    }, { capture: true, signal: s.events.signal });

    // Duree relue de temps en temps : rediffusion d'un direct encore en
    // cours, ou autre video lancee sous la fenetre.
    video.addEventListener("timeupdate", () => {
      if (Date.now() - readAt > DURATION_MS) refresh();
      else paint();
    }, opts);
    video.addEventListener("seeking", paint, opts);
    video.addEventListener("durationchange", refresh, opts);
    refresh();
  }

  const validLayout = (b) =>
    !!b && ["left", "top", "width", "height"].every((k) => Number.isFinite(b[k])) && b.width >= 100 && b.height >= 100;

  // Position et taille (unites de chrome.windows), par le programme Windows :
  // une place plus grande que la fenetre depasse le plafond de Chrome.
  function placeAt(s, b) {
    setBounds(s.win, { left: b.left, top: b.top, width: b.width, height: b.height }, true);
  }

  function currentLayout(win) {
    return { left: win.screenX, top: win.screenY, width: win.outerWidth, height: win.outerHeight };
  }

  // Place de l'epingle : clic = la fenetre y retourne (position et taille),
  // clic droit = retenir la place actuelle. Grandir reste plafonne par Chrome
  // a 25 % de la surface de l'ecran ; la place par defaut est en dessous.
  // Places par site (arrivee sur un site, ouverture) : background.js, message doc-pip-place.
  async function goToSavedPlace(s) {
    const { [LAYOUT_KEY]: saved } = await chrome.storage.local.get(LAYOUT_KEY);
    if (state !== s) return;
    s.beforeMax = null;
    placeAt(s, validLayout(saved) ? saved : DEFAULT_LAYOUT);
  }

  // Plus grande fenetre que Chrome permet (80 % de l'ecran entier, en
  // largeur et en hauteur, arrondi comme lui), centree sur l'ecran hors barre
  // des taches. Le chat s'y cache : il prendrait de la hauteur a la video.
  function maxLayout(win) {
    const sc = win.screen;
    const width = Math.round(sc.width * MAX_WINDOW_RATIO);
    const height = Math.round(sc.height * MAX_WINDOW_RATIO);
    const left = (sc.availLeft || 0) + Math.round((sc.availWidth - width) / 2);
    const top = (sc.availTop || 0) + Math.round((sc.availHeight - height) / 2);
    return { left, top, width, height };
  }

  function isMaximized(win) {
    const max = maxLayout(win);
    return win.outerWidth >= max.width - MAX_TOLERANCE && win.outerHeight >= max.height - MAX_TOLERANCE;
  }

  // Double-clic sur la video : agrandir au maximum, ou revenir a la place
  // d'avant. Compte a la main sur pointerup (pas l'evenement dblclick), ou
  // le glisser de la fenetre sait deja si c'etait un clic.
  // Le sens se lit sur la taille reelle : une fenetre agrandie puis
  // retrecie a la main s'agrandit de nouveau. Au maximum sans place d'avant
  // (agrandie a la main, ou apres l'epingle ou l'arrivee sur un site, qui
  // l'oublient) : retour a la place de l'epingle.
  function onVideoClick(s, e) {
    const last = s.lastClick;
    s.lastClick = { t: e.timeStamp, x: e.screenX, y: e.screenY };
    if (!last || e.timeStamp - last.t > DOUBLE_CLICK_MS) return;
    if (Math.hypot(e.screenX - last.x, e.screenY - last.y) > DRAG_THRESHOLD) return;
    s.lastClick = null; // un troisieme clic ne rebascule pas
    if (isMaximized(s.win)) {
      const back = s.beforeMax;
      s.beforeMax = null;
      if (back) placeAt(s, back);
      else goToSavedPlace(s).catch((err) => console.warn("[DocPiP] place retenue introuvable:", err.message));
    } else {
      s.beforeMax = currentLayout(s.win);
      placeAt(s, maxLayout(s.win));
    }
  }

  function enableLayout(s, pinBtn) {
    const { win } = s;
    pinBtn.addEventListener("click", () => {
      goToSavedPlace(s).catch((e) => console.warn("[DocPiP] place retenue introuvable:", e.message));
    });
    pinBtn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      chrome.storage.local.set({ [LAYOUT_KEY]: currentLayout(win) });
      pinBtn.classList.add("saved");
      win.setTimeout(() => pinBtn.classList.remove("saved"), 700);
    });
  }

  // Chaine ou rediffusion changee sous la fenetre (raid, navigation) : le
  // chat suit. Page sans chat (repertoire) : le mini-lecteur garde la video
  // precedente, et le chat avec.
  function followChannel() {
    const s = state;
    if (!s) return;
    const page = readPage();
    const source = chatSource(page);
    if (!source || source === s.source) return;
    s.source = source;
    s.page = page;
    s.chatBtn.hidden = false;
    if (s.chatOn) startChat(s);
    else stopChat(s);
  }

  function mount(win, video, page, chatOn) {
    const doc = win.document;
    const style = doc.createElement("style");
    style.textContent = STYLE;
    doc.head.append(style);

    const stage = doc.createElement("div");
    stage.className = "stage";
    const bar = doc.createElement("div");
    bar.className = "bar";
    const playBtn = button(doc, "play", "pause");
    const backBtn = button(doc, "skip", "back", "10");
    backBtn.title = "Reculer de 10 s (flèche gauche)";
    backBtn.hidden = true;
    const fwdBtn = button(doc, "skip", "fwd", "10");
    fwdBtn.title = "Avancer de 10 s (flèche droite)";
    fwdBtn.hidden = true;
    const seekUi = seekBar(doc);
    const muteBtn = button(doc, "mute", "volume");
    const volume = doc.createElement("input");
    volume.type = "range";
    volume.min = "0";
    volume.max = "1";
    volume.step = "0.01";
    volume.value = String(video.volume);
    volume.title = "Volume";
    const spacer = doc.createElement("span");
    spacer.className = "sp";
    const pinBtn = button(doc, "pin", "pin");
    pinBtn.title = "Remettre la fenêtre à sa place (clic droit : retenir la place actuelle)";
    const chatBtn = button(doc, "chat", "chat", "Chat");
    chatBtn.hidden = !chatSource(page); // page sans chaine ni rediffusion : pas de chat
    bar.append(seekUi.row, backBtn, playBtn, fwdBtn, muteBtn, volume, spacer, pinBtn, chatBtn);
    const band = doc.createElement("div");
    band.className = "band";
    band.hidden = true;
    const list = doc.createElement("div");
    list.className = "list";
    band.append(list);

    // La video ne quitte la page qu'une fois le retour garanti (pagehide).
    const wasPlaying = !video.paused;
    const home = { parent: video.parentNode, next: video.nextSibling };
    const events = new AbortController();
    const s = {
      win, video, home, events, stage, band, list, chatBtn,
      page, source: chatSource(page), chat: null, chatOn: false, muted: false, showMuted: null,
      poll: 0, lastClick: null, beforeMax: null,
    };
    state = s;
    win.addEventListener("pagehide", unmount, { once: true });
    stage.append(video, bar);
    doc.body.append(stage, band);
    if (wasPlaying && video.paused) video.play().catch(() => {});
    document.documentElement.setAttribute(OPEN_ATTR, "");

    try {
      const syncPlay = () => {
        playBtn.replaceChildren(icon(doc, video.paused ? "play" : "pause"));
        stage.classList.toggle("paused", video.paused);
      };
      video.addEventListener("play", syncPlay, { signal: events.signal });
      video.addEventListener("pause", syncPlay, { signal: events.signal });
      syncPlay();
      // Par le lecteur Twitch (player.js, monde MAIN) : un direct en pause y
      // est decharge et video.play() ne le relance pas. Sans reponse de
      // player.js (extension rechargee), la <video> directement.
      playBtn.addEventListener("click", () => {
        const play = video.paused;
        const ev = new CustomEvent("trinitx-pip-play", { detail: play, cancelable: true });
        if (!document.dispatchEvent(ev)) return;
        if (play) video.play().catch(() => {});
        else video.pause();
      });
      chatBtn.addEventListener("click", () => {
        if (state !== s) return;
        setChat(!s.chatOn);
        chrome.storage.local.set({ [CHAT_KEY]: s.chatOn });
      });
      enableSound(s, muteBtn, volume);
      enableLayout(s, pinBtn);
      enableDrag(s);
      enableSeek(s, { ...seekUi, bar, back: backBtn, fwd: fwdBtn });
      keepFocusWhileHovered(s);
      win.addEventListener("resize", onResize, { signal: events.signal });
      setChat(chatOn);
      s.poll = setInterval(followChannel, POLL_MS);
    } catch (e) {
      win.close(); // pagehide remet la video en place
      throw e;
    }
  }

  // Remet la video dans le lecteur Twitch, a sa place, toujours en lecture.
  function restoreVideo({ video, home, win }) {
    if (video.ownerDocument !== win.document) return; // deja reprise par Twitch
    if (!home.parent.isConnected) {
      console.warn("[DocPiP] lecteur Twitch reconstruit pendant le PiP : video non remise");
      return;
    }
    const wasPlaying = !video.paused;
    const next = home.next && home.next.parentNode === home.parent ? home.next : null;
    home.parent.insertBefore(video, next);
    if (wasPlaying && video.paused) video.play().catch(() => {});
  }

  // Fenetre fermee (croix, raccourci, retour a l'onglet) : la video d'abord.
  function unmount() {
    const s = state;
    if (!s) return;
    state = null;
    restoreVideo(s);
    document.documentElement.removeAttribute(OPEN_ATTR);
    clearInterval(s.poll);
    s.events.abort();
    if (s.chat) s.chat.stop();
  }

  // video : celle qu'un bouton de la page vient de mettre en PiP natif, sinon
  // la plus grande de la frame du haut (l'apercu au survol de twitch-preview
  // vit dans une iframe et ne doit pas partir en PiP). Qualite max et volume :
  // player.js (monde MAIN), content script et injecte avant chaque raccourci.
  let opening = false; // double clic : une seule fenetre
  async function open(video = document.pictureInPictureElement || pickVideo()) {
    if (!window.documentPictureInPicture) return { status: "unsupported" };
    if (documentPictureInPicture.window || opening) return { status: "opened" };
    if (!video) return { status: "no-video" };
    opening = true;
    try {
      const page = readPage(true);
      const stored = await chrome.storage.local.get(CHAT_KEY);
      const chatOn = !!stored[CHAT_KEY] && !!chatSource(page);
      // PiP natif encore ouvert (bouton de la page) : requestWindow ne repond
      // jamais tant qu'il est la (mesure), on le ferme d'abord.
      if (document.pictureInPictureElement) await document.exitPictureInPicture().catch(() => {});
      // Chrome reprend d'habitude la taille de la fenetre precedente.
      const win = await documentPictureInPicture.requestWindow({
        width: OPEN_W,
        height: Math.round(OPEN_W / RATIO),
      });
      mount(win, video, page, chatOn);
      releaseFocus(win); // Chrome donne le clavier a la fenetre PiP en l'ouvrant
      return { status: "opened" };
    } finally {
      opening = false;
    }
  }

  // Messages de background.js :
  // - son de l'onglet coupe ou remis ailleurs (raccourci, audio solo) : l'icone suit ;
  // - arrivee sur un site qui a sa place, ou ouverture de la fenetre quand
  //   ce site est affiche : la fenetre y va, et le chat
  //   reprend l'etat retenu avec elle (comme un clic sur le bouton Chat) ;
  // - popup qui retient la place pour un site : la place actuelle et le chat.
  // Video sans chaine ni rediffusion (bouton Chat cache) : le chat n'existe
  // pas, il n'est ni change ni retenu.
  // Sans fenetre ouverte, rien ne repond.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !state) return;
    if (msg.type === "doc-pip-muted" && state.showMuted) state.showMuted(!!msg.muted);
    if (msg.type === "doc-pip-place" && validLayout(msg.bounds)) {
      state.beforeMax = null;
      placeAt(state, msg.bounds);
      if (typeof msg.chat === "boolean" && state.source && msg.chat !== state.chatOn) {
        setChat(msg.chat);
        chrome.storage.local.set({ [CHAT_KEY]: msg.chat });
      }
    }
    if (msg.type === "doc-pip-get-bounds") {
      const layout = currentLayout(state.win);
      sendResponse(state.source ? { ...layout, chat: state.chatOn } : layout);
    }
  });

  const isAlive = () => {
    try {
      return !!chrome.runtime.id;
    } catch {
      return false;
    }
  };

  // Module PiP coupe (popup, interrupteur maitre) : on laisse le PiP natif.
  let moduleOn = true;
  const readModule = ({ modules, masterEnabled }) => {
    moduleOn = masterEnabled !== false && (!modules || modules.pip !== false);
  };
  chrome.storage.local.get(["modules", "masterEnabled"]).then(readModule, () => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes.modules || changes.masterEnabled)) {
      chrome.storage.local.get(["modules", "masterEnabled"]).then(readModule, () => {});
    }
  });

  // Repli quand la fenetre maison n'a pas pu s'ouvrir : le PiP natif que
  // BTTV voulait, encore porte par son clic.
  function nativeFallback(video) {
    if (!video || !video.isConnected || video.ownerDocument !== document) return;
    document.documentElement.setAttribute(NATIVE_ATTR, "");
    video.requestPictureInPicture().catch((err) => {
      document.documentElement.removeAttribute(NATIVE_ATTR);
      console.warn("[DocPiP] PiP natif impossible aussi:", err.message);
    });
  }

  // Bouton PiP de BTTV : player.js (monde MAIN) a detourne son appel au PiP
  // natif et attend notre accord (preventDefault). Le clic compte encore comme
  // geste : la fenetre maison s'ouvre tout de suite, sans PiP natif. Sans
  // accord (extension rechargee, module coupe), BTTV ouvre son PiP natif.
  document.addEventListener("trinitx-pip-request", (e) => {
    if (!isAlive() || !moduleOn) return;
    e.preventDefault();
    if (state) {
      state.win.close(); // pagehide remet la video en place
      return;
    }
    const video = e.target instanceof HTMLVideoElement ? e.target : pickVideo();
    open(video)
      .then((r) => {
        if (r.status === "opened") {
          // background.js : la fenetre prend la place du site de cette page.
          chrome.runtime.sendMessage({ type: "doc-pip-opened" }).catch(() => {});
          return;
        }
        console.warn("[DocPiP] fenetre maison non ouverte:", r.status);
        nativeFallback(video);
      })
      .catch((err) => {
        console.warn("[DocPiP] fenetre maison impossible:", err.message);
        nativeFallback(video);
      });
  }, true);

  // Fenetre ouverte : la video n'est plus dans le lecteur, BTTV ne trouve plus
  // rien a mettre en PiP et son bouton ne ferait rien. Son clic la referme.
  document.addEventListener("click", (e) => {
    if (!state || !isAlive()) return;
    const btn = e.target instanceof Element && e.target.closest("#bttv-picture-in-picture, #bttv-picture-in-picture-wrapper");
    if (!btn) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    state.win.close();
  }, true);

  // Autre PiP natif (menu de Chrome, script d'un autre monde) : remplace par
  // la fenetre maison. Le PiP natif a consomme le clic (requestWindow
  // refuserait, mesure) : background.js rouvre avec le faux geste du
  // debugger, comme pour le raccourci. S'il echoue, le PiP natif reste.
  // L'evenement ne remonte pas : on l'ecoute en phase de capture.
  document.addEventListener("enterpictureinpicture", (e) => {
    const root = document.documentElement;
    if (root.hasAttribute(NATIVE_ATTR)) {
      root.removeAttribute(NATIVE_ATTR); // repli natif voulu
      return;
    }
    if (!(e.target instanceof HTMLVideoElement) || state || !isAlive() || !moduleOn) return;
    chrome.runtime.sendMessage({ type: "doc-pip-from-native" }).catch((err) => {
      console.warn("[DocPiP] PiP maison impossible, PiP natif garde:", err.message);
    });
  }, true);

  window.__trinitxDocPip = { open, isAlive };
  document.documentElement.setAttribute(READY_ATTR, "");
})();
