// Relais Cloudflare pour l'IA d'Index prépa.
// À coller dans un Worker Cloudflare (Workers & Pages → Create → Hello World → Edit code).
// Variables à créer dans le Worker (Settings → Variables and Secrets) :
//   GEMINI_KEY  (type Secret) : ta clé Gemini (aistudio.google.com → Get API key)
//   CODE_HASH   (type Text)   : l'empreinte du code d'accès du site (la valeur HASH dans index.html)
// Commentaires du site (Bindings → Add binding → KV namespace) :
//   COMS        (KV namespace) : le stockage « index-commentaires »

const ORIGINES = ["https://rouxxalicia.github.io"];
const MODELE = "gemini-3.5-flash-lite";

const CONSIGNE = `Tu es l'assistant de révision d'Index prépa, le site d'Alicia, étudiante en 2e année de prépa ECG (voie ESH), qui prépare BCE et Ecricome.
Elle a sélectionné un passage d'une page du site et te pose une question dessus.
Règles :
- Réponds en français (sauf si elle écrit dans une autre langue), clairement, en 3 à 8 phrases sauf si elle demande plus.
- Appuie-toi d'abord sur le passage et sur la page fournie ; tu peux ajouter tes connaissances, mais n'invente jamais un chiffre, une date, une citation ou un titre d'ouvrage. Si tu n'es pas sûr, dis-le.
- Pense « concours » : dis à quoi ça sert dans une dissertation ou une khôlle (ce que ça montre, dans quel type de sujet, quel auteur va dans le même sens ou contre).
- Tu peux mettre les notions clés en **gras**. Pas de titres, pas de longs listes.`;

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": ORIGINES.includes(origin) ? origin : ORIGINES[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

async function sha256(t) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const h = cors(origin);
    if (req.method === "OPTIONS") return new Response(null, { headers: h });
    const repondre = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...h, "Content-Type": "application/json" } });

    if (req.method !== "POST" || !ORIGINES.includes(origin)) return repondre({ erreur: "Accès refusé." }, 403);

    let d;
    try { d = await req.json(); } catch (e) { return repondre({ erreur: "Requête invalide." }, 400); }
    if (!d.code || (await sha256(String(d.code))) !== env.CODE_HASH) return repondre({ erreur: "code" }, 401);

    // Commentaires : lire / ajouter / modifier / supprimer (stockés dans le KV « COMS »)
    if (new URL(req.url).pathname === "/coms") {
      if (!env.COMS) return repondre({ erreur: "Stockage des commentaires pas encore branché (binding COMS)." }, 500);
      const txt = (v, n) => String(v || "").slice(0, n);
      let tout = {};
      try { tout = JSON.parse((await env.COMS.get("tout")) || "{}"); } catch (e) { tout = {}; }
      const a = d.action, c = d.com || {};
      if (a === "ajouter") {
        if (!txt(c.texte, 4000).trim() || !c.page || !c.quote) return repondre({ erreur: "Commentaire vide." }, 400);
        const id = "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        tout[id] = { page: txt(c.page, 300), quote: txt(c.quote, 400), texte: txt(c.texte, 4000), nom: txt(c.nom, 40), date: new Date().toISOString() };
      } else if (a === "modifier") {
        const id = String(d.id || "");
        if (!tout[id]) return repondre({ erreur: "Commentaire introuvable." }, 404);
        if (txt(c.texte, 4000).trim()) tout[id].texte = txt(c.texte, 4000);
        tout[id].maj = new Date().toISOString();
      } else if (a === "supprimer") {
        delete tout[String(d.id || "")];
      } else if (a !== "lire") return repondre({ erreur: "Action inconnue." }, 400);
      if (a !== "lire") await env.COMS.put("tout", JSON.stringify(tout));
      return repondre({ coms: tout });
    }

    const passage = String(d.passage || "").slice(0, 3000);
    const page = String(d.page || "").slice(0, 20000);
    const titre = String(d.titre || "").slice(0, 300);
    const histo = Array.isArray(d.historique) ? d.historique.slice(-10) : [];

    const contents = [{
      role: "user",
      parts: [{ text: `PAGE : ${titre}\n\nTEXTE DE LA PAGE :\n${page}\n\nPASSAGE SÉLECTIONNÉ :\n« ${passage} »` }],
    }, { role: "model", parts: [{ text: "Compris, j'ai le passage et la page." }] }];
    for (const m of histo) {
      if (!m || !m.texte) continue;
      contents.push({ role: m.role === "ia" ? "model" : "user", parts: [{ text: String(m.texte).slice(0, 4000) }] });
    }

    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODELE}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: CONSIGNE }] },
        contents,
        generationConfig: { temperature: 0.4, maxOutputTokens: 1200 },
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const quota = r.status === 429;
      console.log("Erreur Gemini", r.status, JSON.stringify(j).slice(0, 500));
      return repondre({ erreur: quota ? "Limite gratuite de Gemini atteinte pour le moment, réessaie dans une minute." : "L'IA n'a pas répondu (" + r.status + " : " + ((j.error && j.error.message) || "").slice(0, 200) + ")." }, 502);
    }
    const texte = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("").trim();
    return repondre({ reponse: texte || "Pas de réponse, reformule ta question." });
  },
};
