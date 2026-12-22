// Cockpit — Envoyer a Claude : le bouton « Envoyer le prompt a Claude » de
// l'accueil du Cockpit (dashboard.ariasolutions.fr) passe son prompt ici. Le
// service worker le confie au programme Windows native-host/arkadia-chat.exe,
// qui ouvre un chat en arriere-plan dans le projet Cockpit d'Arkadia.
//
// Contrat avec la page (app/lib/cockpit/arkadia-bridge.ts du Cockpit), par des
// CustomEvent sur document, detail en JSON (texte) :
// - trinitx-claude-ping : preventDefault = l'extension est la, le bouton
//   propose l'envoi. Personne ne repond : le bouton copie le prompt.
// - trinitx-claude-send { id, prompt } : preventDefault = pris en charge, puis
//   trinitx-claude-reply { id, ok, error }.
(() => {
  // Garde : le module peut etre re-injecte dans un onglet deja ouvert. Une
  // copie orpheline (extension rechargee) ne repond plus : la neuve la remplace.
  const previous = window.__cockpitSendToClaude;
  if (previous && previous.alive()) return;
  if (previous) previous.stop();

  const TAG = "[CockpitSendToClaude]";
  const alive = () => !!(chrome.runtime && chrome.runtime.id);

  function onPing(e) {
    if (alive()) e.preventDefault();
  }

  function onSend(e) {
    if (!alive()) return;
    let request;
    try {
      request = JSON.parse(e.detail);
    } catch {
      return;
    }
    if (!request || typeof request.id !== "string" || typeof request.prompt !== "string") return;
    e.preventDefault();
    const reply = (result) =>
      document.dispatchEvent(
        new CustomEvent("trinitx-claude-reply", {
          detail: JSON.stringify({ id: request.id, ok: !!(result && result.ok), error: result && result.error }),
        }),
      );
    // Un vrai clic seulement : un script de la page ne lance pas de session.
    if (!navigator.userActivation.isActive) {
      reply({ ok: false, error: "no-click" });
      return;
    }
    chrome.runtime
      .sendMessage({ type: "cockpit-send-to-claude", prompt: request.prompt })
      .then((result) => reply(result || { ok: false, error: "pas de réponse" }))
      .catch((err) => {
        console.warn(TAG, "envoi impossible :", err.message);
        reply({ ok: false, error: err.message });
      });
  }

  document.addEventListener("trinitx-claude-ping", onPing);
  document.addEventListener("trinitx-claude-send", onSend);
  window.__cockpitSendToClaude = {
    alive,
    stop() {
      document.removeEventListener("trinitx-claude-ping", onPing);
      document.removeEventListener("trinitx-claude-send", onSend);
    },
  };
})();
