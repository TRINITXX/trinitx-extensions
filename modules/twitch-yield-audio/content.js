// Twitch — Son cede aux videos : indice de la page pour le service worker.
// Chrome garde un onglet "audible" ~2 s apres la fin du son (mesure le
// 13/12/2026) : ce script dit tout de suite au service worker que les videos
// de la page se sont tues (pause, son coupe, fin), pour rendre le son a
// Twitch sans attendre. Seul le cadre principal est injecte ; un son hors
// <video>/<audio> (WebAudio, cadre) reste couvert par l'etat de Chrome.
(() => {
  // Reinjection : une copie vivante ecoute deja -> rien a faire. Une copie
  // orpheline (extension rechargee) ne peut plus parler au service worker :
  // on la debranche et on prend sa place. D'ou un objet { alive, stop } au
  // lieu du simple drapeau window.__xxxLoaded des autres modules, qui
  // laisserait l'orpheline seule en place.
  const prev = window.__twitchYieldAudio;
  if (prev && prev.alive()) return;
  if (prev) prev.stop();
  if (/(^|\.)twitch\.tv$/i.test(location.hostname)) return;

  // Une pause suivie d'une lecture (pub puis video, video suivante, reprise)
  // ne compte pas : sans cette attente, Twitch reprendrait le son entre les
  // deux.
  const QUIET_MS = 400;
  // Les evenements des medias ne remontent pas, mais passent par la phase
  // de capture du document.
  const EVENTS = ["play", "playing", "pause", "ended", "emptied", "volumechange"];
  let last = null;
  let timer = null;

  function alive() {
    try {
      return !!chrome.runtime.id;
    } catch {
      return false;
    }
  }

  function hasSound() {
    for (const m of document.querySelectorAll("video, audio")) {
      if (!m.paused && !m.ended && !m.muted && m.volume > 0) return true;
    }
    return false;
  }

  function send(sound) {
    if (sound === last) return;
    last = sound;
    try {
      chrome.runtime.sendMessage({ type: "yield-audio-state", sound }).catch(() => {});
    } catch {
      stop(); // contexte invalide : extension rechargee
    }
  }

  function onMedia() {
    clearTimeout(timer);
    if (hasSound()) {
      send(true);
      return;
    }
    timer = setTimeout(() => {
      if (!hasSound()) send(false);
    }, QUIET_MS);
  }

  function stop() {
    clearTimeout(timer);
    for (const e of EVENTS) document.removeEventListener(e, onMedia, true);
  }

  for (const e of EVENTS) document.addEventListener(e, onMedia, true);
  window.__twitchYieldAudio = { alive, stop };
})();
