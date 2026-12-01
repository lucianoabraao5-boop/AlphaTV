const fs = require("fs");
const path = require("path");
const express = require("express");

const router = express.Router();

const CANAIS_DIR = path.join(__dirname, "..", "canais");
const MY_IPTV_DIR = path.join(CANAIS_DIR, "my-iptv-channels");
const CANAIS_CUSTOM_FILE = path.join(CANAIS_DIR, "canais-adicionados.json");

const CANAIS_BASE_FALLBACK = [
  {
    nome: "RTP 1 (Demo HLS)",
    grupo: "Portugal",
    logo: "",
    url: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
  },
  {
    nome: "Big Buck Bunny (MP4 Teste)",
    grupo: "Entretenimento",
    logo: "",
    url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4",
  },
  {
    nome: "Elephants Dream (MP4 Teste)",
    grupo: "Cinema",
    logo: "",
    url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4",
  },
];

function garantirPastaCanais() {
  if (!fs.existsSync(CANAIS_DIR)) {
    fs.mkdirSync(CANAIS_DIR, { recursive: true });
  }
}

function normalizarCanal(item, indiceFallback = 0) {
  if (!item || typeof item !== "object") return null;
  const url = String(
    item.url || item.stream || item.uri || item.link || "",
  ).trim();
  if (!url) return null;

  return {
    nome: String(
      item.nome || item.name || item.title || `Canal ${indiceFallback + 1}`,
    ).trim(),
    grupo: String(
      item.grupo || item.group || item.categoria || item.category || "Geral",
    ).trim(),
    logo: String(
      item.logo || item.tvgLogo || item.tvg_logo || item.image || "",
    ).trim(),
    url,
  };
}

function parseConteudoM3U(conteudo) {
  const linhas = String(conteudo || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const canais = [];
  let pendente = null;

  for (const linha of linhas) {
    if (linha.startsWith("#EXTINF:")) {
      const logoMatch = linha.match(/tvg-logo="([^"]*)"/i);
      const grupoMatch = linha.match(/group-title="([^"]*)"/i);
      const virgulaIdx = linha.lastIndexOf(",");
      const nome =
        virgulaIdx >= 0 ? linha.slice(virgulaIdx + 1).trim() : "Canal sem nome";

      pendente = {
        nome: nome || "Canal sem nome",
        grupo: grupoMatch && grupoMatch[1] ? grupoMatch[1].trim() : "Geral",
        logo: logoMatch && logoMatch[1] ? logoMatch[1].trim() : "",
        url: "",
      };
    } else if (!linha.startsWith("#")) {
      if (pendente) {
        pendente.url = linha;
        canais.push(pendente);
        pendente = null;
      } else {
        canais.push({
          nome: `Canal ${canais.length + 1}`,
          grupo: "Geral",
          logo: "",
          url: linha,
        });
      }
    }
  }

  return canais;
}

function lerModuloMyIptvChannels() {
  if (!fs.existsSync(MY_IPTV_DIR)) return [];
  try {
    delete require.cache[require.resolve(MY_IPTV_DIR)];
    const modulo = require(MY_IPTV_DIR);
    const bruto = Array.isArray(modulo)
      ? modulo
      : Array.isArray(modulo?.canais)
        ? modulo.canais
        : Array.isArray(modulo?.channels)
          ? modulo.channels
          : typeof modulo?.getChannels === "function"
            ? modulo.getChannels()
            : typeof modulo?.obterCanais === "function"
              ? modulo.obterCanais()
              : [];

    return bruto.map((item, idx) => normalizarCanal(item, idx)).filter(Boolean);
  } catch (e) {
    return [];
  }
}

function lerFicheirosDePasta(pasta) {
  const resultado = [];
  if (!fs.existsSync(pasta)) return resultado;

  function percorrer(dirAtual) {
    const entradas = fs.readdirSync(dirAtual, { withFileTypes: true });
    for (const entrada of entradas) {
      const caminhoCompleto = path.join(dirAtual, entrada.name);
      if (entrada.isDirectory()) {
        percorrer(caminhoCompleto);
      } else if (entrada.isFile()) {
        const ext = path.extname(entrada.name).toLowerCase();
        try {
          if (ext === ".json") {
            const raw = JSON.parse(fs.readFileSync(caminhoCompleto, "utf8"));
            const lista = Array.isArray(raw)
              ? raw
              : Array.isArray(raw?.canais)
                ? raw.canais
                : Array.isArray(raw?.channels)
                  ? raw.channels
                  : [];
            lista.forEach((item, idx) => {
              const normalizado = normalizarCanal(item, idx);
              if (normalizado) resultado.push(normalizado);
            });
          } else if (ext === ".m3u" || ext === ".m3u8" || ext === ".txt") {
            const texto = fs.readFileSync(caminhoCompleto, "utf8");
            resultado.push(...parseConteudoM3U(texto));
          }
        } catch (e) {}
      }
    }
  }

  percorrer(pasta);
  return resultado;
}

function obterTodosCanais() {
  garantirPastaCanais();

  const deModulo = lerModuloMyIptvChannels();
  const deFicheiros = lerFicheirosDePasta(CANAIS_DIR);
  const combinados = [...deModulo, ...deFicheiros];

  const fonteFinal = combinados.length > 0 ? combinados : CANAIS_BASE_FALLBACK;

  const mapa = new Map();
  fonteFinal.forEach((canal) => {
    if (canal && canal.url && !mapa.has(canal.url)) {
      mapa.set(canal.url, canal);
    }
  });

  return Array.from(mapa.values());
}

router.get("/api/canais", (req, res) => {
  try {
    const canais = obterTodosCanais();
    return res.json({ ok: true, total: canais.length, canais });
  } catch (e) {
    return res
      .status(500)
      .json({
        ok: false,
        erro: "Erro ao ler canais.",
        canais: CANAIS_BASE_FALLBACK,
      });
  }
});

router.post("/api/canais/acrescentar", (req, res) => {
  try {
    garantirPastaCanais();
    const { nome, grupo, logo, url, m3uTexto } = req.body || {};
    let existentes = [];

    if (fs.existsSync(CANAIS_CUSTOM_FILE)) {
      try {
        const lido = JSON.parse(fs.readFileSync(CANAIS_CUSTOM_FILE, "utf8"));
        if (Array.isArray(lido)) existentes = lido;
      } catch (e) {}
    }

    const novosCanais = [];

    if (m3uTexto && String(m3uTexto).trim()) {
      novosCanais.push(...parseConteudoM3U(String(m3uTexto)));
    }

    if (url && String(url).trim()) {
      const canalUnitario = normalizarCanal(
        { nome, grupo, logo, url },
        existentes.length,
      );
      if (canalUnitario) novosCanais.push(canalUnitario);
    }

    if (novosCanais.length === 0) {
      return res
        .status(400)
        .json({ ok: false, erro: "Informe um URL de canal ou conteúdo M3U." });
    }

    const atualizados = [...existentes, ...novosCanais];
    fs.writeFileSync(
      CANAIS_CUSTOM_FILE,
      JSON.stringify(atualizados, null, 2),
      "utf8",
    );

    const todos = obterTodosCanais();
    return res.json({ ok: true, total: todos.length, canais: todos });
  } catch (e) {
    return res
      .status(500)
      .json({ ok: false, erro: "Erro ao acrescentar canal." });
  }
});

module.exports = router;
