// X — Ouvrir dans Claude : bouton a gauche de Grok sur chaque tweet. Un clic
// recupere le tweet par l'API interne de X (texte, medias, tweet cite, tweets
// parents, fil de l'auteur, 20 premieres reponses dans l'ordre de X) et le
// confie au service worker, qui ouvre un chat Arkadia en arriere-plan dans le
// projet Claude Desktop (programme Windows native-host/arkadia-chat.exe).
(() => {
  // Garde : le module peut etre re-injecte dans un onglet deja ouvert.
  if (window.__xOpenInClaudeLoaded) return;
  window.__xOpenInClaudeLoaded = true;

  const TAG = "[XOpenInClaude]";

  // Bearer public du client web de X (comme x-quick-block), pas l'API payante.
  const BEARER =
    "Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

  // TweetDetail : query id et features releves le 25/11/2026 dans
  // fa0311/TwitterInternalAPIDocument (docs/json/API.json, mis a jour chaque
  // jour). X les fait tourner : sur un refus, le service worker relit ce
  // fichier (message x-open-in-claude-query) et le module reessaie une fois.
  const DEFAULT_QUERY = {
    queryId: "dQDdKtt882nl-Km98FJGSQ",
    features: {
      rweb_video_screen_enabled: false,
      rweb_cashtags_enabled: true,
      profile_label_improvements_pcf_label_in_post_enabled: true,
      responsive_web_profile_redirect_enabled: true,
      rweb_tipjar_consumption_enabled: false,
      verified_phone_label_enabled: false,
      creator_subscriptions_tweet_preview_api_enabled: true,
      responsive_web_graphql_timeline_navigation_enabled: true,
      premium_content_api_read_enabled: false,
      communities_web_enable_tweet_community_results_fetch: true,
      c9s_tweet_anatomy_moderator_badge_enabled: true,
      responsive_web_grok_analyze_button_fetch_trends_enabled: false,
      responsive_web_grok_analyze_post_followups_enabled: true,
      rweb_cashtags_composer_attachment_enabled: true,
      responsive_web_jetfuel_frame: true,
      rweb_sports_post_context_enabled: true,
      x_elections_post_context_enabled: true,
      responsive_web_grok_share_attachment_enabled: true,
      responsive_web_grok_annotations_enabled: true,
      articles_preview_enabled: true,
      responsive_web_edit_tweet_api_enabled: true,
      rweb_conversational_replies_downvote_enabled: false,
      graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
      view_counts_everywhere_api_enabled: true,
      longform_notetweets_consumption_enabled: true,
      responsive_web_twitter_article_tweet_consumption_enabled: true,
      content_disclosure_indicator_enabled: true,
      content_disclosure_ai_generated_indicator_enabled: true,
      responsive_web_grok_show_grok_translated_post: true,
      responsive_web_grok_analysis_button_from_backend: true,
      post_ctas_fetch_enabled: true,
      freedom_of_speech_not_reach_fetch_enabled: true,
      standardized_nudges_misinfo: true,
      tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
      longform_notetweets_rich_text_read_enabled: true,
      longform_notetweets_inline_media_enabled: false,
      responsive_web_nested_quote_preview_enabled: true,
      responsive_web_grok_image_annotation_enabled: true,
      responsive_web_grok_imagine_annotation_enabled: true,
      responsive_web_grok_community_note_auto_translation_is_enabled: true,
      responsive_web_enhance_cards_enabled: false,
    },
  };
  const FIELD_TOGGLES = {
    withArticleRichContentState: false,
    withArticlePlainText: true,
    withGrokAnalyze: false,
    withDisallowedReplyControls: false,
  };

  const MAX_REPLIES = 20;
  // Reponses de chaque fil gardees sous la reponse (souvent l'auteur qui repond).
  const MAX_ANSWERS = 2;
  // Pages de reponses et depliages du fil de l'auteur : bornes du trafic.
  const MAX_PAGES = 3;
  const MAX_THREAD_EXPANSIONS = 5;

  const TWEET_SELECTOR = 'article[data-testid="tweet"]';
  const CARET_SELECTOR = 'button[data-testid="caret"]';
  const BTN_CLASS = "x-open-in-claude-btn";
  const STYLE_ID = "x-open-in-claude-style";
  const TOAST_ID = "x-open-in-claude-toast";

  // Logo de Claude (simple-icons, CC0), en currentColor.
  const CLAUDE_PATH =
    "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z";

  // --- Requetes a l'API interne de X ---------------------------------------

  function getCookie(name) {
    const m = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return m ? decodeURIComponent(m[1]) : null;
  }

  async function storedQuery() {
    try {
      const { xTweetDetailQuery } = await chrome.storage.local.get("xTweetDetailQuery");
      if (xTweetDetailQuery && xTweetDetailQuery.queryId) return xTweetDetailQuery;
    } catch {}
    return DEFAULT_QUERY;
  }

  // Ordre des reponses : celui que X montre. x-auto-sort (actif par defaut)
  // force le tri par likes sur la page, on demande donc le meme tri.
  async function rankingMode() {
    try {
      const { modules, masterEnabled } = await chrome.storage.local.get(["modules", "masterEnabled"]);
      const autoSort = !modules || modules.xAutoSort !== false;
      if (autoSort && masterEnabled !== false) return "Likes";
    } catch {}
    return "Relevance";
  }

  async function fetchDetail(query, tweetId, rank, cursor) {
    const ct0 = getCookie("ct0");
    if (!ct0) throw new Error("not-logged-in");
    const variables = {
      focalTweetId: tweetId,
      with_rux_injections: false,
      rankingMode: rank,
      includePromotedContent: false,
      withCommunity: true,
      withQuickPromoteEligibilityTweetFields: false,
      withBirdwatchNotes: true,
      withVoice: true,
    };
    if (cursor) {
      variables.cursor = cursor;
      variables.referrer = "tweet";
    }
    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
      features: JSON.stringify(query.features),
      fieldToggles: JSON.stringify(FIELD_TOGGLES),
    });
    const res = await fetch(
      `${location.origin}/i/api/graphql/${query.queryId}/TweetDetail?${params}`,
      {
        credentials: "include",
        headers: {
          authorization: BEARER,
          "x-csrf-token": ct0,
          "x-twitter-active-user": "yes",
          "x-twitter-auth-type": "OAuth2Session",
          "x-twitter-client-language": document.documentElement.lang || "fr",
          "content-type": "application/json",
        },
      },
    );
    if (!res.ok) {
      const err = new Error("HTTP " + res.status);
      err.status = res.status;
      throw err;
    }
    const json = await res.json();
    if (!json || !json.data || !json.data.threaded_conversation_with_injections_v2) {
      const err = new Error("reponse sans conversation");
      err.status = 400;
      throw err;
    }
    return json;
  }

  // Un refus (query id ou features perimes) : une seule relecture du depot de
  // suivi par le service worker, puis un nouvel essai.
  async function fetchDetailFresh(state, tweetId, rank, cursor) {
    try {
      return await fetchDetail(state.query, tweetId, rank, cursor);
    } catch (e) {
      const stale = e.status === 400 || e.status === 404 || e.status === 422;
      if (!stale || state.refreshed) throw e;
      state.refreshed = true;
      const fresh = await chrome.runtime.sendMessage({ type: "x-open-in-claude-query" });
      if (!fresh || !fresh.queryId) throw e;
      state.query = fresh;
      return fetchDetail(state.query, tweetId, rank, cursor);
    }
  }

  // --- Lecture de la reponse TweetDetail ------------------------------------

  function unwrap(result) {
    let r = result;
    if (r && r.__typename === "TweetWithVisibilityResults") r = r.tweet;
    return r && r.legacy && r.rest_id ? r : null;
  }

  function cursorOf(itemContent) {
    return itemContent && itemContent.value && /cursor/i.test(itemContent.itemType || itemContent.__typename || "")
      ? itemContent.value
      : null;
  }

  // Une page : tweets de tete (parents puis tweet ouvert), fils de reponses
  // (chacun : ses tweets + son curseur « voir plus »), curseur de page suivante.
  function readPage(json, page) {
    const instructions =
      json.data.threaded_conversation_with_injections_v2.instructions || [];
    for (const inst of instructions) {
      if (inst.type === "TimelineAddToModule") {
        const mod = page.modules.get(inst.moduleEntryId);
        if (mod) addModuleItems(mod, inst.moduleItems || []);
        continue;
      }
      if (inst.type !== "TimelineAddEntries") continue;
      for (const entry of inst.entries || []) {
        const id = entry.entryId || "";
        const content = entry.content || {};
        if (id.startsWith("tweet-")) {
          const t = unwrap(content.itemContent && content.itemContent.tweet_results && content.itemContent.tweet_results.result);
          if (t) page.head.push(t);
        } else if (id.startsWith("conversationthread-")) {
          const mod = { id, tweets: [], showMore: null };
          addModuleItems(mod, content.items || []);
          page.modules.set(id, mod);
        } else if (id.startsWith("cursor-bottom")) {
          page.bottom = cursorOf(content.itemContent) || content.value || null;
        }
      }
    }
  }

  function addModuleItems(mod, items) {
    mod.showMore = null;
    for (const it of items) {
      const ic = it.item && it.item.itemContent;
      if (!ic) continue;
      const t = unwrap(ic.tweet_results && ic.tweet_results.result);
      if (t) {
        if (!mod.tweets.some((x) => x.rest_id === t.rest_id)) mod.tweets.push(t);
      } else if (cursorOf(ic)) {
        mod.showMore = ic.value;
      }
    }
  }

  function decode(text) {
    return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  }

  function authorOf(r) {
    const u = (r.core && r.core.user_results && r.core.user_results.result) || {};
    return {
      id: u.rest_id || null,
      name: (u.core && u.core.name) || (u.legacy && u.legacy.name) || "",
      handle: (u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name) || "",
    };
  }

  function simplify(result, depth = 0) {
    const r = unwrap(result);
    if (!r) return null;
    const legacy = r.legacy;
    const author = authorOf(r);
    const note = r.note_tweet && r.note_tweet.note_tweet_results && r.note_tweet.note_tweet_results.result;
    let text = (note && note.text) || legacy.full_text || "";
    const urls = [
      ...((note && note.entity_set && note.entity_set.urls) || []),
      ...((legacy.entities && legacy.entities.urls) || []),
    ];
    for (const u of urls) {
      if (u.url && u.expanded_url) text = text.split(u.url).join(u.expanded_url);
    }
    // Les liens t.co des medias n'apportent rien : les medias sont listes a part.
    for (const m of (legacy.entities && legacy.entities.media) || []) {
      if (m.url) text = text.split(m.url).join("");
    }
    const media = ((legacy.extended_entities && legacy.extended_entities.media) || []).map((m) => {
      if (m.type === "photo") {
        return { type: "photo", url: m.media_url_https + "?name=large", alt: m.ext_alt_text || undefined };
      }
      const mp4 = ((m.video_info && m.video_info.variants) || [])
        .filter((v) => v.content_type === "video/mp4")
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const ms = m.video_info && m.video_info.duration_millis;
      return {
        type: m.type === "animated_gif" ? "gif" : "video",
        url: mp4.length ? mp4[0].url : null,
        durationSec: ms ? Math.round(ms / 1000) : undefined,
        poster: m.media_url_https,
      };
    });
    const links = [...new Set(urls.map((u) => u.expanded_url).filter(Boolean))];
    const tweet = {
      id: r.rest_id,
      url: `https://x.com/${author.handle || "i"}/status/${r.rest_id}`,
      author: { name: author.name, handle: author.handle },
      date: legacy.created_at ? new Date(legacy.created_at).toISOString() : undefined,
      text: decode(text).trim(),
      lang: legacy.lang,
      stats: {
        likes: legacy.favorite_count,
        retweets: legacy.retweet_count,
        replies: legacy.reply_count,
        quotes: legacy.quote_count,
        bookmarks: legacy.bookmark_count,
        views: r.views && r.views.count ? Number(r.views.count) : undefined,
      },
    };
    if (media.length) tweet.media = media;
    if (links.length) tweet.links = links;
    const card = cardOf(r);
    if (card) tweet.card = card;
    const art = r.article && r.article.article_results && r.article.article_results.result;
    if (art) {
      // Texte entier, jamais coupe : la fin d'un long article compte autant que
      // son debut (l'hote natif accepte 16 Mo).
      tweet.article = {
        title: art.title,
        partial: art.plain_text ? undefined : "X n'a donne que l'apercu de l'article, pas son texte entier.",
        text: String(art.plain_text || art.preview_text || ""),
      };
    }
    if (depth === 0 && r.quoted_status_result) {
      const quoted = simplify(r.quoted_status_result.result, 1);
      if (quoted) tweet.quoted = quoted;
    }
    return tweet;
  }

  // Apercu d'un lien (« De bfmtv.com ») : titre et description de la carte.
  function cardOf(r) {
    const values = r.card && r.card.legacy && r.card.legacy.binding_values;
    if (!Array.isArray(values)) return null;
    const get = (key) => {
      const v = values.find((b) => b.key === key);
      return v && v.value ? v.value.string_value : undefined;
    };
    const card = {
      title: get("title"),
      description: get("description"),
      domain: get("vanity_url") || get("domain"),
    };
    return card.title || card.description ? card : null;
  }

  function replyTo(r) {
    return r.legacy.in_reply_to_status_id_str || null;
  }

  async function collect(tweetId) {
    const state = { query: await storedQuery(), refreshed: false };
    const rank = await rankingMode();
    const page = { head: [], modules: new Map(), bottom: null };
    readPage(await fetchDetailFresh(state, tweetId, rank, null), page);

    const focal = page.head.find((t) => t.rest_id === tweetId);
    if (!focal) throw new Error("tweet introuvable dans la reponse");
    const authorId = authorOf(focal).id;
    // Du plus ancien au plus recent : le tri par likes inverse l'ordre des
    // tweets parents (x-auto-sort ne le retablit que sur la page).
    const parents = page.head
      .filter((t) => t !== focal)
      .sort((a, b) => (BigInt(a.rest_id) < BigInt(b.rest_id) ? -1 : 1));
    // Une requete de suite qui echoue garde ce qui est deja lu.
    const missing = [];

    // Fil de l'auteur : la chaine de ses reponses a lui-meme depuis le tweet
    // ouvert. Un fil long s'arrete sur un « voir plus » : on le deplie.
    const thread = [];
    const inThread = new Set();
    let expansions = 0;
    for (;;) {
      const last = thread.length ? thread[thread.length - 1] : focal;
      let next = null;
      for (const mod of page.modules.values()) {
        next = mod.tweets.find(
          (t) => authorOf(t).id === authorId && replyTo(t) === last.rest_id && !inThread.has(t.rest_id),
        );
        if (next) break;
      }
      if (!next) {
        // Fin du fil visible : un module qui finit sur le dernier tweet du fil
        // et porte un « voir plus » cache la suite.
        const mod = [...page.modules.values()].find(
          (m) => m.showMore && m.tweets.length && m.tweets[m.tweets.length - 1].rest_id === last.rest_id,
        );
        if (!mod) break;
        if (expansions >= MAX_THREAD_EXPANSIONS) {
          missing.push("la suite du fil de l'auteur (fil tres long)");
          break;
        }
        expansions++;
        const before = mod.tweets.length;
        try {
          readPage(await fetchDetailFresh(state, tweetId, rank, mod.showMore), page);
        } catch (e) {
          missing.push(`la suite du fil de l'auteur (${e.message})`);
          break;
        }
        if (mod.tweets.length === before) break;
        continue;
      }
      thread.push(next);
      inThread.add(next.rest_id);
    }

    // Reponses des autres : la tete de chaque fil de reponses, avec les 2
    // tweets suivants du fil. Pages suivantes jusqu'a 20 reponses.
    const replies = [];
    const seen = new Set();
    let pages = 1;
    for (;;) {
      for (const mod of page.modules.values()) {
        if (replies.length >= MAX_REPLIES) break;
        const headTweet = mod.tweets.find((t) => !inThread.has(t.rest_id));
        if (!headTweet || seen.has(headTweet.rest_id)) continue;
        seen.add(headTweet.rest_id);
        const reply = simplify(headTweet);
        if (!reply) continue;
        const answers = mod.tweets
          .filter((t) => t !== headTweet && !inThread.has(t.rest_id))
          .slice(0, MAX_ANSWERS)
          .map((t) => simplify(t))
          .filter(Boolean);
        if (answers.length) reply.answers = answers;
        replies.push(reply);
      }
      if (replies.length >= MAX_REPLIES || !page.bottom || pages >= MAX_PAGES) break;
      const cursor = page.bottom;
      page.bottom = null;
      pages++;
      try {
        readPage(await fetchDetailFresh(state, tweetId, rank, cursor), page);
      } catch (e) {
        missing.push(`les reponses au-dela de ${replies.length} (${e.message})`);
        break;
      }
    }

    const result = {
      tweet: simplify(focal),
      parents: parents.map((t) => simplify(t)).filter(Boolean),
      authorThread: thread.map((t) => simplify(t)).filter(Boolean),
      replies,
      repliesOrder: rank === "Likes" ? "les plus aimees d'abord (tri de x-auto-sort)" : "pertinence (tri par defaut de X)",
    };
    if (missing.length) result.partial = `Lecture incomplete, il manque ${missing.join(" et ")}.`;
    return result;
  }

  // Repli quand l'API refuse : ce que montre la page pour ce tweet.
  function fromPage(article, tweetId, reason) {
    const textEl = article.querySelector('[data-testid="tweetText"]');
    const photos = [...article.querySelectorAll('img[src*="pbs.twimg.com/media/"]')].map((img) => ({
      type: "photo",
      url: img.src.replace(/([?&]name=)\w+/, "$1large"),
    }));
    const media = photos.slice();
    if (article.querySelector('[data-testid="videoPlayer"], video')) media.push({ type: "video", url: null });
    const handle = screenNameOf(article);
    return {
      partial: `API de X indisponible (${reason}) : seul le contenu visible du tweet est fourni, sans les reponses. Les medias peuvent inclure ceux du tweet cite.`,
      tweet: {
        id: tweetId,
        url: `https://x.com/${handle || "i"}/status/${tweetId}`,
        author: { handle },
        text: textEl ? textEl.innerText.trim() : "",
        media: media.length ? media : undefined,
      },
      parents: [],
      authorThread: [],
      replies: [],
    };
  }

  // --- Bouton -----------------------------------------------------------------

  function screenNameOf(article) {
    const scope = article.querySelector('[data-testid="User-Name"]') || article;
    for (const link of scope.querySelectorAll('a[href^="/"]')) {
      const href = link.getAttribute("href");
      if (/^\/[A-Za-z0-9_]{1,15}$/.test(href)) return href.slice(1);
    }
    return "";
  }

  // Le lien de l'heure du tweet porte son id (le tweet ouvert aussi, en bas).
  // Une pub n'en a pas : elle n'a pas de bouton, jamais l'id d'un autre tweet.
  function tweetIdOf(article) {
    const time = article.querySelector('a[href*="/status/"] time');
    const link = time && time.closest("a");
    const m = link && link.getAttribute("href").match(/\/status\/(\d+)/);
    return m ? m[1] : null;
  }

  let toastTimer = 0;
  function toast(message) {
    let el = document.getElementById(TOAST_ID);
    if (!el) {
      el = document.createElement("div");
      el.id = TOAST_ID;
      document.body.appendChild(el);
      // Un premier style calcule, sinon la premiere apparition saute sans transition.
      el.getBoundingClientRect();
    }
    el.textContent = message;
    el.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("visible"), 4000);
  }

  const ERRORS = {
    "arkadia-off": "Arkadia n'est pas ouvert : ouvre-le puis reclique.",
    "no-host": "Programme Windows absent : lancer native-host\\install.ps1.",
    "not-logged-in": "Connecte-toi à X pour envoyer un tweet à Claude.",
    "no-tweet": "Tweet introuvable.",
  };

  function setState(btn, state, title) {
    btn.dataset.state = state;
    btn.title = title;
    if (state === "done" || state === "error") {
      setTimeout(() => {
        if (btn.dataset.state !== state) return;
        btn.dataset.state = "";
        btn.title = "Ouvrir dans Claude";
      }, 4000);
    }
  }

  async function onClick(btn) {
    if (btn.dataset.state === "busy") return;
    const article = btn.closest(TWEET_SELECTOR);
    const tweetId = article && tweetIdOf(article);
    if (!tweetId) {
      setState(btn, "error", ERRORS["no-tweet"]);
      toast(ERRORS["no-tweet"]);
      return;
    }
    setState(btn, "busy", "Envoi à Claude…");
    let data;
    try {
      data = await collect(tweetId);
    } catch (e) {
      console.warn(TAG, "API TweetDetail indisponible, repli sur la page :", e.message);
      if (e.message === "not-logged-in") {
        setState(btn, "error", ERRORS["not-logged-in"]);
        toast(ERRORS["not-logged-in"]);
        return;
      }
      data = fromPage(article, tweetId, e.message);
    }
    data.source = "Bouton Claude de l'extension TRINITX sur x.com";
    data.fetchedAt = new Date().toISOString();
    let reply;
    try {
      reply = await chrome.runtime.sendMessage({ type: "x-open-in-claude", tweetId, data });
    } catch (e) {
      reply = { ok: false, error: e.message };
    }
    if (reply && reply.ok) {
      setState(btn, "done", "Envoyé : Claude répond dans Arkadia");
      toast(data.partial ? "Envoyé à Claude, mais il manque une partie du contenu" : "Envoyé à Claude, il répond dans Arkadia");
    } else {
      const message = ERRORS[reply && reply.error] || "Échec de l'envoi : " + ((reply && reply.error) || "pas de réponse");
      setState(btn, "error", message);
      toast(message);
    }
  }

  function buildButton() {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = BTN_CLASS;
    btn.title = "Ouvrir dans Claude";
    btn.setAttribute("aria-label", "Ouvrir dans Claude");
    btn.innerHTML = `<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path fill="currentColor" d="${CLAUDE_PATH}"></path></svg>`;
    btn.addEventListener("click", (e) => {
      // X ouvrirait le tweet sur un clic dans l'article.
      e.preventDefault();
      e.stopPropagation();
      // Un vrai clic seulement : un script de la page ne lance pas de session.
      if (!e.isTrusted) return;
      onClick(btn);
    });
    return btn;
  }

  // A gauche du bouton Grok de l'en-tete ; sans Grok, a gauche des autres
  // boutons de l'en-tete (bloc de x-quick-block, puis « ... »).
  function processArticle(article) {
    if (article.querySelector("." + BTN_CLASS)) return;
    const caret = article.querySelector(CARET_SELECTOR);
    if (!caret || !caret.parentElement || !tweetIdOf(article)) return;
    let anchor = null;
    for (let el = caret.parentElement, i = 0; el && el !== article && i < 4; el = el.parentElement, i++) {
      anchor = el.querySelector('button[aria-label*="Grok" i], a[href*="/i/grok"]');
      if (anchor) break;
    }
    if (!anchor) {
      anchor = caret.parentElement.querySelector(".x-quick-block-btn") || caret;
    }
    anchor.parentElement.insertBefore(buildButton(), anchor);
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .${BTN_CLASS} {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        /* Meme technique que x-quick-block et le caret de X : cible 32x32 mais
           20 px dans la ligne d'en-tete, sinon chaque tweet grandit de 12 px et
           la restauration du scroll de X saute au retour arriere. */
        margin: -6px 0;
        padding: 0;
        border: none;
        background: transparent;
        color: rgb(113, 118, 123);
        border-radius: 9999px;
        cursor: pointer;
        -webkit-appearance: none;
        transition: color 0.15s, background-color 0.15s;
      }
      .${BTN_CLASS}:hover {
        color: #d97757;
        background-color: rgba(217, 119, 87, 0.12);
      }
      .${BTN_CLASS}[data-state="busy"] {
        color: #d97757;
        cursor: progress;
        animation: x-open-in-claude-pulse 1s ease-in-out infinite;
      }
      .${BTN_CLASS}[data-state="done"] { color: #00ba7c; }
      .${BTN_CLASS}[data-state="error"] { color: #f4212e; }
      @keyframes x-open-in-claude-pulse {
        50% { opacity: 0.35; }
      }
      @media (prefers-reduced-motion: reduce) {
        .${BTN_CLASS}[data-state="busy"] { animation: none; }
      }
      #${TOAST_ID} {
        position: fixed;
        left: 50%;
        bottom: 24px;
        transform: translate(-50%, 8px);
        z-index: 2147483647;
        max-width: 90vw;
        background: rgba(32, 35, 39, 0.98);
        color: #e7e9ea;
        padding: 10px 16px;
        border-radius: 9999px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
        font: 14px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.25s, transform 0.25s;
      }
      #${TOAST_ID}.visible {
        opacity: 1;
        transform: translate(-50%, 0);
      }
    `;
    document.head.appendChild(style);
  }

  let scanScheduled = false;
  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    requestAnimationFrame(() => {
      scanScheduled = false;
      document.querySelectorAll(TWEET_SELECTOR).forEach(processArticle);
    });
  }

  injectStyles();
  scheduleScan();
  // X virtualise le fil : les tweets entrent et sortent du DOM en continu.
  new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
  console.log(TAG, "pret");
})();
