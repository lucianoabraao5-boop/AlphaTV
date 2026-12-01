const fs = require("fs");
const path = require("path");
const express = require("express");

const router = express.Router();

const CANAIS_DIR = path.join(__dirname, "..", "canais");
const CANAIS_CUSTOM_FILE = path.join(CANAIS_DIR, "canais-adicionados.json");

function garantirPastaCanais() {
  if (!fs.existsSync(CANAIS_DIR)) {
    fs.mkdirSync(CANAIS_DIR, { recursive: true });
  }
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
      const nome = virgulaIdx >= 0 ? linha.slice(virgulaIdx + 1).trim() : "Canal sem nome";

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

function lerCanaisDaPasta() {
  garantirPastaCanais();
  const resultado = [];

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
            const lista = Array.isArray(raw) ? raw : Array.isArray(raw.canais) ? raw.canais : [];
            for (const item of lista) {
              if (item && (item.url || item.stream)) {
                resultado.push({
                  nome: item.nome || item.name || "Canal",
                  grupo: item.grupo || item.group || "Geral",
                  logo: item.logo || item.tvgLogo || "",
                  url: item.url || item.stream,
                });
              }
            }
          } else if (ext === ".m3u" || ext === ".m3u8" || ext === ".txt") {
            const texto = fs.readFileSync(caminhoCompleto, "utf8");
            resultado.push(...parseConteudoM3U(texto));
          }
        } catch (e) {
          // Ignora ficheiro mal formatado sem travar a rota
        }
      }
    }
  }

  percorrer(CANAIS_DIR);
  return resultado;
}

router.get("/api/canais", (req, res) => {
  try {
    const canais = lerCanaisDaPasta();
    return res.json({ ok: true, total: canais.length, canais });
  } catch (e) {
    return res.status(500).json({ ok: false, erro: "Erro ao ler canais.", canais: [] });
  }
});

router.post("/api/canais/acrescentar", (req, res) => {
  try {
    garantirPastaCanais();
    const { nome, grupo, logo, url, m3uTexto } = req.body || {};
    let existentes = [];

    if (fs.existsSync(CANAIS_CUSTOM_FILE)) {
      const lido = JSON.parse(fs.readFileSync(CANAIS_CUSTOM_FILE, "utf8"));
      if (Array.isArray(lido)) existentes = lido;
    }

    const novosCanais = [];

    if (m3uTexto && String(m3uTexto).trim()) {
      novosCanais.push(...parseConteudoM3U(String(m3uTexto)));
    }

    if (url && String(url).trim()) {
      novosCanais.push({
        nome: String(nome || "Novo Canal").trim() || "Novo Canal",
        grupo: String(grupo || "Geral").trim() || "Geral",
        logo: String(logo || "").trim(),
        url: String(url).trim(),
      });
    }

    if (novosCanais.length === 0) {
      return res.status(400).json({ ok: false, erro: "Informe um URL de canal ou conteúdo M3U." });
    }

    const atualizados = [...existentes, ...novosCanais];
    fs.writeFileSync(CANAIS_CUSTOM_FILE, JSON.stringify(atualizados, null, 2), "utf8");

    const todos = lerCanaisDaPasta();
    return res.json({ ok: true, total: todos.length, canais: todos });
  } catch (e) {
    return res.status(500).json({ ok: false, erro: "Erro ao acrescentar canal." });
  }
});

module.exports = router;