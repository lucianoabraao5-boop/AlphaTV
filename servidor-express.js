require("dotenv").config();

const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");
const cookieParser = require("cookie-parser");
const conectarDB = require("./config/db");
const User = require("./models/User");
const Compra = require("./models/Compra");
const userRoutes = require("./routes/userRoutes");
const videoRoutes = require("./routes/videoRoutes");
const {
  METODOS_PAGAMENTO_PADRAO,
  MOEDAS_WISE,
  obterListaPlanos,
  gerarCodigoPromocional,
} = require("./services/alphaService");

const app = express();
app.set("trust proxy", 1);

const PORT = process.env.PORT || 3000;
const INATIVIDADE_ADMIN_MS = 30 * 60 * 1000;
const QUATRO_HORAS_MS = 4 * 60 * 60 * 1000;

conectarDB();

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static("public"));
app.use("/canais", express.static(path.join(__dirname, "canais")));
app.use(cookieParser());

const isProduction = process.env.NODE_ENV === "production";

app.use(
  session({
    secret: process.env.SESSION_SECRET || "alphatv_chave_secreta_2026",
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 1000 * 60 * 60 * 24,
      httpOnly: true,
      sameSite: "lax",
      secure: isProduction,
    },
  }),
);

const DATA_DIR = path.join(__dirname, "data");
const CONFIG_FILE = path.join(DATA_DIR, "admin-config.json");
const CANAIS_DIR = path.join(__dirname, "canais");

const CANAIS_FALLBACK = [
  {
    id: 1,
    nome: "RTP 1 (Demo HLS)",
    grupo: "Portugal",
    categoria: "Portugal",
    logo: "",
    url: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
    adulto: false,
  },
  {
    id: 2,
    nome: "Big Buck Bunny (MP4 Teste)",
    grupo: "Entretenimento",
    categoria: "Entretenimento",
    logo: "",
    url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4",
    adulto: false,
  },
  {
    id: 3,
    nome: "Elephants Dream (MP4 Teste)",
    grupo: "Cinema",
    categoria: "Cinema",
    logo: "",
    url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4",
    adulto: false,
  },
];

const configPadrao = {
  whatsapp: "",
  telegram: "",
  entidade: "21478",
  referenciaBase: "900",
  precosPlanos: {
    30: 9.99,
    60: 17.99,
    90: 24.99,
    180: 44.99,
    270: 64.99,
    360: 79.99,
  },
  metodosPagamento: METODOS_PAGAMENTO_PADRAO.map((m) => ({
    ...m,
    referencia: m.referencia || "900123456",
  })),
};

function carregarConfigDisco() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(CONFIG_FILE)) {
      const bruto = fs.readFileSync(CONFIG_FILE, "utf8");
      const parsed = JSON.parse(bruto);
      return {
        ...configPadrao,
        ...parsed,
        precosPlanos: {
          ...configPadrao.precosPlanos,
          ...(parsed.precosPlanos || {}),
        },
        metodosPagamento:
          Array.isArray(parsed.metodosPagamento) &&
          parsed.metodosPagamento.length > 0
            ? parsed.metodosPagamento.map((m) => ({
                ...m,
                referencia:
                  m.referencia || parsed.referenciaBase || "900123456",
              }))
            : configPadrao.metodosPagamento,
      };
    }
  } catch (e) {
    console.error("Erro ao carregar config em disco:", e);
  }
  return JSON.parse(JSON.stringify(configPadrao));
}

const configAdmin = carregarConfigDisco();
app.locals.configAdmin = configAdmin;

function salvarConfigDisco() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(configAdmin, null, 2), "utf8");
  } catch (e) {
    console.error("Erro ao guardar config em disco:", e);
  }
}

salvarConfigDisco();

function parsearConteudoCanais(conteudo) {
  const texto = String(conteudo || "").trim();
  if (!texto) return [];

  if (texto.startsWith("{") || texto.startsWith("[")) {
    try {
      const parsed = JSON.parse(texto);
      const lista = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.canais)
          ? parsed.canais
          : Array.isArray(parsed?.channels)
            ? parsed.channels
            : [];

      return lista
        .map((item, idx) => {
          if (!item || typeof item !== "object") return null;
          const url = String(
            item.url || item.stream || item.uri || item.link || "",
          ).trim();
          if (!url) return null;
          const nome = String(
            item.nome || item.name || item.title || `Canal ${idx + 1}`,
          ).trim();
          const grupo = String(
            item.grupo ||
              item.group ||
              item.categoria ||
              item.category ||
              "General",
          ).trim();
          const lower = `${nome} ${grupo}`.toLowerCase();
          return {
            id: item.id ?? idx + 1,
            nome,
            logo: String(
              item.logo || item.tvgLogo || item.tvg_logo || "",
            ).trim(),
            grupo,
            categoria: grupo,
            url,
            adulto:
              item.adulto === true ||
              lower.includes("adult") ||
              lower.includes("+18") ||
              lower.includes("xxx") ||
              lower.includes("erotic"),
          };
        })
        .filter(Boolean);
    } catch (e) {}
  }

  const linhas = texto.split(/\r?\n/);
  const canais = [];
  let atual = null;

  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i].trim();
    if (!linha) continue;

    if (linha.startsWith("#EXTINF")) {
      const logoMatch = linha.match(/tvg-logo="([^"]*)"/i);
      const grupoMatch = linha.match(/group-title="([^"]*)"/i);
      const virgIdx = linha.lastIndexOf(",");
      const nome = virgIdx >= 0 ? linha.slice(virgIdx + 1).trim() : "Canal";
      const grupoRaw =
        grupoMatch && grupoMatch[1].trim() ? grupoMatch[1].trim() : "General";
      const lower = `${nome} ${grupoRaw}`.toLowerCase();
      const adulto =
        lower.includes("adult") ||
        lower.includes("+18") ||
        lower.includes("xxx") ||
        lower.includes("erotic");

      atual = {
        id: canais.length + 1,
        nome: nome || "Canal",
        logo: logoMatch ? logoMatch[1].trim() : "",
        grupo: grupoRaw,
        categoria: grupoRaw,
        url: "",
        adulto,
      };
    } else if (!linha.startsWith("#") && atual) {
      atual.url = linha;
      canais.push(atual);
      atual = null;
    }
  }

  return canais;
}

function obterCanaisDaPasta() {
  if (!fs.existsSync(CANAIS_DIR)) {
    fs.mkdirSync(CANAIS_DIR, { recursive: true });
  }

  const extraidos = [];

  function lerRecursivo(dirAtual) {
    let entradas = [];
    try {
      entradas = fs.readdirSync(dirAtual, { withFileTypes: true });
    } catch (e) {
      return;
    }

    for (const entrada of entradas) {
      const caminhoCompleto = path.join(dirAtual, entrada.name);
      try {
        const stat = fs.statSync(caminhoCompleto);
        if (stat.isDirectory()) {
          lerRecursivo(caminhoCompleto);
        } else if (stat.isFile()) {
          const bruto = fs.readFileSync(caminhoCompleto, "utf8");
          extraidos.push(...parsearConteudoCanais(bruto));
        }
      } catch (e) {}
    }
  }

  lerRecursivo(CANAIS_DIR);

  const fonte = extraidos.length > 0 ? extraidos : CANAIS_FALLBACK;
  const vistos = new Set();
  const resultado = [];

  fonte.forEach((canal, idx) => {
    if (!canal || !canal.url) return;
    const chave = `${String(canal.nome || "").toLowerCase()}||${canal.url}`;
    if (!vistos.has(chave)) {
      vistos.add(chave);
      resultado.push({ ...canal, id: canal.id ?? idx + 1 });
    }
  });

  return resultado;
}

async function verificarAcessoPlayerUtilizador(sessUser) {
  if (!sessUser || !sessUser.id) {
    return { permitido: false, motivo: "nao_autenticado" };
  }

  if (String(sessUser.role || "").toLowerCase() === "administrador") {
    return { permitido: true, motivo: "admin" };
  }

  const user = await User.findById(sessUser.id).lean();
  if (!user) {
    return { permitido: false, motivo: "nao_encontrado" };
  }

  const agora = Date.now();
  let limiteMs = user.pagoAte ? new Date(user.pagoAte).getTime() : 0;

  if (!limiteMs || Number.isNaN(limiteMs)) {
    const baseCriacao = user.criadoEm
      ? new Date(user.criadoEm).getTime()
      : agora;
    limiteMs = baseCriacao + QUATRO_HORAS_MS;
    const novoStatus = limiteMs > agora ? "trial" : "expirado";
    await User.collection.updateOne(
      { _id: user._id },
      {
        $set: {
          pagoAte: new Date(limiteMs),
          statusSubscricao: novoStatus,
        },
      },
    );
  }

  const statusAtual = String(user.statusSubscricao || "").toLowerCase();
  if (statusAtual === "bloqueado" || limiteMs <= agora) {
    if (statusAtual !== "expirado" && statusAtual !== "bloqueado") {
      await User.collection.updateOne(
        { _id: user._id },
        { $set: { statusSubscricao: "expirado" } },
      );
    }
    return {
      permitido: false,
      motivo: "expirado",
      pagoAte: new Date(limiteMs),
    };
  }

  return {
    permitido: true,
    motivo: statusAtual === "ativo" ? "ativo" : "trial",
    pagoAte: new Date(limiteMs),
  };
}

async function exigirAcessoPlayer(req, res, next) {
  try {
    const sessUser = req.session && req.session.utilizador;
    if (!sessUser || !sessUser.id) {
      return res.redirect("/login");
    }

    const acesso = await verificarAcessoPlayerUtilizador(sessUser);
    if (!acesso.permitido) {
      if (req.session && req.session.utilizador) {
        req.session.utilizador.statusSubscricao = "expirado";
        req.session.utilizador.pagoAte = acesso.pagoAte || null;
      }
      return res.redirect("/subscricao?expirado=1");
    }

    if (req.session && req.session.utilizador && acesso.pagoAte) {
      req.session.utilizador.pagoAte = acesso.pagoAte;
      req.session.utilizador.statusSubscricao = acesso.motivo;
    }

    return next();
  } catch (erro) {
    console.error("Erro ao validar acesso ao player:", erro);
    return res.redirect("/subscricao?expirado=1");
  }
}

async function responderListaCanais(req, res) {
  try {
    const sessUser = req.session && req.session.utilizador;
    const acesso = await verificarAcessoPlayerUtilizador(sessUser);
    if (!acesso.permitido) {
      return res.status(403).json({
        ok: false,
        bloqueado: true,
        erro: "O seu período de acesso de 4h expirou. Efetue o pagamento para desbloquear os canais.",
        total: 0,
        canais: [],
      });
    }

    const canais = obterCanaisDaPasta();
    return res.json({ ok: true, total: canais.length, canais });
  } catch (erro) {
    console.error("Erro ao carregar canais:", erro);
    return res.status(500).json({
      ok: false,
      total: CANAIS_FALLBACK.length,
      canais: CANAIS_FALLBACK,
    });
  }
}

app.get("/player", exigirAcessoPlayer);
app.get("/api/canais", responderListaCanais);
app.get("/canais/lista", responderListaCanais);

const mensagensSuporte = [];

let cacheCambioOntem = {
  dataReferencia: null,
  taxas: {
    EUR: 1,
    USD: 1.08,
    BRL: 6.15,
    GBP: 0.84,
    CHF: 0.94,
    CAD: 1.49,
    AUD: 1.65,
    JPY: 164.5,
    SEK: 11.45,
    NOK: 11.75,
    PLN: 4.32,
    AOA: 985.0,
    MZN: 69.0,
    CVE: 110.265,
  },
};

function obterDataOntemISO() {
  const ontem = new Date(Date.now() - 24 * 60 * 60 * 1000);
  return ontem.toISOString().slice(0, 10);
}

async function obterTaxasDiaAnterior() {
  const dataOntem = obterDataOntemISO();
  if (cacheCambioOntem.dataReferencia === dataOntem) {
    return cacheCambioOntem;
  }

  try {
    const resp = await fetch(
      `https://api.frankfurter.app/${dataOntem}?from=EUR`,
    );
    if (resp.ok) {
      const json = await resp.json();
      if (json && json.rates) {
        cacheCambioOntem = {
          dataReferencia: json.date || dataOntem,
          taxas: {
            ...cacheCambioOntem.taxas,
            ...json.rates,
            EUR: 1,
          },
        };
      }
    }
  } catch (e) {}

  return cacheCambioOntem;
}

function isAdminSessao(req) {
  const u = req.session && req.session.utilizador;
  return Boolean(
    u && u.id && String(u.role || "").toLowerCase() === "administrador",
  );
}

function exigirAdminAtivo(req, res, next) {
  if (!isAdminSessao(req)) {
    return res.redirect("/");
  }

  const agora = Date.now();
  const ultimaAtividade = Number(req.session.adminUltimaAtividade || agora);

  if (agora - ultimaAtividade > INATIVIDADE_ADMIN_MS) {
    return req.session.destroy(() => {
      return res.redirect("/?expirado=1");
    });
  }

  req.session.adminUltimaAtividade = agora;
  return next();
}

app.use((req, res, next) => {
  if (isAdminSessao(req)) {
    const agora = Date.now();
    const ultimaAtividade = Number(req.session.adminUltimaAtividade || agora);
    if (agora - ultimaAtividade > INATIVIDADE_ADMIN_MS) {
      return req.session.destroy(() => {
        res.locals.utilizador = null;
        return res.redirect("/?expirado=1");
      });
    }
    req.session.adminUltimaAtividade = agora;
  }

  res.locals.utilizador = req.session.utilizador || null;
  res.locals.configAdmin = configAdmin;
  next();
});

app.get("/api/cambio-ontem", async (req, res) => {
  const dados = await obterTaxasDiaAnterior();
  return res.json({
    dataReferencia: dados.dataReferencia || obterDataOntemISO(),
    base: "EUR",
    moedas: MOEDAS_WISE,
    taxas: dados.taxas,
  });
});

app.get("/admin", exigirAdminAtivo, async (req, res) => {
  try {
    const compras = await Compra.find({}).sort({ criadoEm: -1 }).lean();
    const utilizadores = await User.find({}).sort({ nome: 1 }).lean();

    return res.render("admin", {
      utilizador: req.session.utilizador,
      compras,
      utilizadores,
      configAdmin,
      planos: obterListaPlanos(configAdmin.precosPlanos),
    });
  } catch (erro) {
    console.error("Erro ao carregar /admin:", erro);
    return res.status(500).send("Erro ao carregar painel administrativo.");
  }
});

app.post("/admin/precos-planos", exigirAdminAtivo, (req, res) => {
  [30, 60, 90, 180, 270, 360].forEach((d) => {
    const raw = req.body[`plano_${d}`];
    const valor = Number(String(raw || "").replace(",", "."));
    if (!Number.isNaN(valor) && valor > 0) {
      configAdmin.precosPlanos[d] = Number(valor.toFixed(2));
    }
  });

  if (req.body.entidade && String(req.body.entidade).trim() !== "") {
    configAdmin.entidade = String(req.body.entidade).trim();
  }
  if (
    req.body.referenciaBase &&
    String(req.body.referenciaBase).trim() !== ""
  ) {
    configAdmin.referenciaBase = String(req.body.referenciaBase).trim();
  }

  salvarConfigDisco();
  return res.redirect("/admin");
});

app.post("/admin/metodos-pagamento", exigirAdminAtivo, (req, res) => {
  const acao = String(req.body.acao || "salvar");

  if (acao === "novo") {
    const nomeNovo = String(req.body.novoNome || "").trim();
    const tipoNovo = String(req.body.novoTipo || "transferencia")
      .trim()
      .toLowerCase();
    const entidadeNova = String(
      req.body.novaEntidade || configAdmin.entidade || "21478",
    ).trim();
    const referenciaNova = String(
      req.body.novaReferencia || configAdmin.referenciaBase || "900123456",
    ).trim();
    const chavePixNova = String(req.body.novaChavePix || "").trim();
    const mbwayNovo = String(req.body.novoMbway || "").trim();
    const ibanNovo = String(req.body.novoIban || "").trim();
    const detalheNovo = String(req.body.novoDetalhe || "").trim();

    if (nomeNovo) {
      const slug = nomeNovo
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "_");

      configAdmin.metodosPagamento.push({
        id: `${slug}_${Date.now().toString().slice(-4)}`,
        tipo: tipoNovo,
        nome: nomeNovo,
        entidade: entidadeNova,
        referencia: referenciaNova,
        chavePix: chavePixNova,
        numeroMbway: mbwayNovo,
        iban: ibanNovo,
        detalhe: detalheNovo || "Método configurado pelo administrador",
        ativo: true,
      });
      salvarConfigDisco();
    }
    return res.redirect("/admin");
  }

  if (acao.startsWith("remover_")) {
    const idRemover = acao.replace("remover_", "");
    configAdmin.metodosPagamento = configAdmin.metodosPagamento.filter(
      (m) => m.id !== idRemover,
    );
    salvarConfigDisco();
    return res.redirect("/admin");
  }

  configAdmin.metodosPagamento = configAdmin.metodosPagamento.map((m) => {
    const nome = String(req.body[`nome_${m.id}`] || m.nome).trim();
    const tipo = String(req.body[`tipo_${m.id}`] || m.tipo || "transferencia")
      .trim()
      .toLowerCase();
    const entidade = String(
      req.body[`entidade_${m.id}`] || configAdmin.entidade || m.entidade,
    ).trim();
    const referencia = String(
      req.body[`referencia_${m.id}`] ??
        m.referencia ??
        configAdmin.referenciaBase ??
        "900123456",
    ).trim();
    const chavePix = String(
      req.body[`chavePix_${m.id}`] ?? m.chavePix ?? "",
    ).trim();
    const numeroMbway = String(
      req.body[`mbway_${m.id}`] ?? m.numeroMbway ?? "",
    ).trim();
    const iban = String(req.body[`iban_${m.id}`] ?? m.iban ?? "").trim();
    const detalhe = String(
      req.body[`detalhe_${m.id}`] ?? m.detalhe ?? "",
    ).trim();
    const ativo = req.body[`ativo_${m.id}`] === "on";

    return {
      ...m,
      nome,
      tipo,
      entidade,
      referencia,
      chavePix,
      numeroMbway,
      iban,
      detalhe,
      ativo,
    };
  });

  salvarConfigDisco();
  return res.redirect("/admin");
});

app.post(
  "/admin/utilizador/:id/codigo-promocional",
  exigirAdminAtivo,
  async (req, res) => {
    try {
      const user = await User.findById(req.params.id);
      if (!user) return res.redirect("/admin");

      if (!user.codigoPromocional) {
        user.codigoPromocional = gerarCodigoPromocional();
      }
      user.codigoPromocionalLiberado = true;
      await user.save();

      return res.redirect("/admin");
    } catch (erro) {
      console.error("Erro ao disponibilizar código:", erro);
      return res.redirect("/admin");
    }
  },
);

app.post(
  "/admin/utilizador/:id/renovar-4h",
  exigirAdminAtivo,
  async (req, res) => {
    try {
      const user = await User.findById(req.params.id);
      if (!user) return res.redirect("/admin");

      const agora = Date.now();
      const baseMs =
        user.pagoAte && new Date(user.pagoAte).getTime() > agora
          ? new Date(user.pagoAte).getTime()
          : agora;

      const novoLimite = new Date(baseMs + QUATRO_HORAS_MS);

      await User.collection.updateOne(
        { _id: user._id },
        {
          $set: {
            pagoAte: novoLimite,
            statusSubscricao:
              String(user.statusSubscricao || "").toLowerCase() === "ativo"
                ? "ativo"
                : "trial",
          },
        },
      );

      return res.redirect("/admin");
    } catch (erro) {
      console.error("Erro ao renovar 4h:", erro);
      return res.redirect("/admin");
    }
  },
);

app.post(
  "/admin/utilizador/:id/bloquear",
  exigirAdminAtivo,
  async (req, res) => {
    try {
      const user = await User.findById(req.params.id);
      if (!user) return res.redirect("/admin");

      await User.collection.updateOne(
        { _id: user._id },
        {
          $set: {
            pagoAte: new Date(Date.now() - 1000),
            statusSubscricao: "expirado",
          },
        },
      );

      return res.redirect("/admin");
    } catch (erro) {
      console.error("Erro ao bloquear acesso:", erro);
      return res.redirect("/admin");
    }
  },
);

app.post("/admin/utilizador/:id/dias", exigirAdminAtivo, async (req, res) => {
  try {
    const dias = Math.max(1, Math.min(3650, parseInt(req.body.dias, 10) || 30));
    const user = await User.findById(req.params.id);
    if (!user) return res.redirect("/admin");

    const agora = new Date();
    const baseMs =
      user.pagoAte && new Date(user.pagoAte).getTime() > agora.getTime()
        ? new Date(user.pagoAte).getTime()
        : agora.getTime();

    const validoAte = new Date(baseMs + dias * 24 * 60 * 60 * 1000);

    await User.collection.updateOne(
      { _id: user._id },
      {
        $set: {
          pagoAte: validoAte,
          statusSubscricao: "ativo",
        },
      },
    );

    return res.redirect("/admin");
  } catch (erro) {
    console.error("Erro ao renovar dias:", erro);
    return res.redirect("/admin");
  }
});

app.post(
  "/admin/confirmar-pagamento/:codigoRecibo",
  exigirAdminAtivo,
  async (req, res) => {
    try {
      const rawParam = String(
        req.params.codigoRecibo || req.body?.codigoRecibo || "",
      ).trim();
      let codigo = rawParam;
      try {
        codigo = decodeURIComponent(rawParam).trim();
      } catch (e) {
        codigo = rawParam;
      }

      if (!codigo) {
        return res.redirect("/admin?erroConfirmacao=codigo_invalido");
      }

      const compra = await Compra.findOne({
        codigoRecibo: new RegExp(
          "^" + codigo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$",
          "i",
        ),
      }).lean();

      if (!compra) {
        return res.redirect("/admin?erroConfirmacao=nao_encontrado");
      }

      let user = null;
      if (compra.utilizadorId) {
        try {
          user = await User.findById(compra.utilizadorId);
        } catch (e) {}
      }
      if (!user && compra.emailUtilizador) {
        user = await User.findOne({
          email: new RegExp(
            "^" +
              String(compra.emailUtilizador)
                .trim()
                .replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
              "$",
            "i",
          ),
        });
      }

      const agora = new Date();
      const diasPlano = Math.max(1, Number(compra.planoDias || 30));
      const baseMs =
        user &&
        user.statusSubscricao === "ativo" &&
        user.pagoAte &&
        new Date(user.pagoAte).getTime() > agora.getTime()
          ? new Date(user.pagoAte).getTime()
          : agora.getTime();
      const validoAte = new Date(baseMs + diasPlano * 24 * 60 * 60 * 1000);

      await Compra.collection.updateOne(
        { _id: compra._id },
        {
          $set: {
            status: "confirmado",
            confirmadoPorAdmin: true,
            confirmadoPorAdminId: String(req.session.utilizador.id || ""),
            confirmadoEm: agora,
            validoAte,
          },
        },
      );

      if (user) {
        const registoRecibo = {
          codigoRecibo: compra.codigoRecibo,
          planoDias: diasPlano,
          nomePlano: compra.nomePlano,
          valorBase: compra.valorBase,
          desconto: compra.desconto,
          valorFinal: compra.valorFinal,
          moeda: compra.moeda || "EUR",
          valorConvertido: compra.valorConvertido || compra.valorFinal,
          moedaConvertida: compra.moedaConvertida || compra.moeda || "EUR",
          taxaCambioOntem: compra.taxaCambioOntem || 1,
          dataCambioOntem: compra.dataCambioOntem || obterDataOntemISO(),
          metodoPagamento: compra.metodoPagamento,
          entidadePagamento: compra.entidadePagamento || configAdmin.entidade,
          referenciaPagamento: compra.referenciaPagamento,
          chavePix: compra.chavePix || "",
          numeroMbway: compra.numeroMbway || "",
          iban: compra.iban || "",
          codigoPromocionalUsado: compra.codigoPromocionalUsado,
          status: "confirmado",
          confirmadoPorAdmin: true,
          dataPagamento: agora,
          validoAte,
        };

        const historicoAtual = Array.isArray(user.historicoCompras)
          ? [...user.historicoCompras]
          : [];
        const idx = historicoAtual.findIndex(
          (c) =>
            c &&
            String(c.codigoRecibo || "")
              .trim()
              .toLowerCase() ===
              String(compra.codigoRecibo || "")
                .trim()
                .toLowerCase(),
        );
        if (idx >= 0) {
          historicoAtual[idx] = registoRecibo;
        } else {
          historicoAtual.push(registoRecibo);
        }

        await User.collection.updateOne(
          { _id: user._id },
          {
            $set: {
              statusSubscricao: "ativo",
              pagoAte: validoAte,
              historicoCompras: historicoAtual,
            },
          },
        );
      }

      return res.redirect("/admin?confirmado=1");
    } catch (erro) {
      console.error("Erro ao confirmar pagamento:", erro);
      return res.redirect("/admin?erroConfirmacao=servidor");
    }
  },
);

app.post("/pagamento/:codigoRecibo/apagar", async (req, res) => {
  try {
    const sessUser = req.session?.utilizador;
    if (!sessUser || !sessUser.id) return res.redirect("/");

    const codigo = decodeURIComponent(
      String(req.params.codigoRecibo || ""),
    ).trim();
    const compra = await Compra.findOne({ codigoRecibo: codigo });
    if (!compra) {
      return res.redirect(isAdminSessao(req) ? "/admin" : "/subscricao");
    }

    const ehAdmin = isAdminSessao(req);
    const ehDono = String(compra.utilizadorId) === String(sessUser.id);
    const estaPendente =
      String(compra.status || "").toLowerCase() !== "confirmado" ||
      compra.confirmadoPorAdmin !== true;

    if ((ehAdmin || ehDono) && estaPendente) {
      await Compra.deleteOne({ _id: compra._id });
    }

    return res.redirect(ehAdmin ? "/admin" : "/subscricao");
  } catch (erro) {
    console.error("Erro ao apagar pagamento pendente:", erro);
    return res.redirect(isAdminSessao(req) ? "/admin" : "/subscricao");
  }
});

app.post("/api/admin/contato-suporte", exigirAdminAtivo, (req, res) => {
  configAdmin.whatsapp = String(req.body.whatsapp || "").trim();
  configAdmin.telegram = String(req.body.telegram || "").trim();
  salvarConfigDisco();
  return res.json({ ok: true, configAdmin });
});

app.get("/api/suporte/mensagens", (req, res) => {
  const sessUser = req.session?.utilizador;
  if (!sessUser || !sessUser.id) {
    return res.status(401).json({ erro: "Não autenticado" });
  }

  const isAdmin = String(sessUser.role || "").toLowerCase() === "administrador";
  const clienteEmailQuery = String(req.query.clienteEmail || "")
    .trim()
    .toLowerCase();

  let filtradas = mensagensSuporte;
  if (!isAdmin) {
    const meuEmail = String(sessUser.email || "")
      .trim()
      .toLowerCase();
    filtradas = mensagensSuporte.filter(
      (m) =>
        !m.clienteEmail ||
        m.clienteEmail === meuEmail ||
        m.clienteEmail === "geral@alphatv",
    );
  } else if (clienteEmailQuery) {
    filtradas = mensagensSuporte.filter(
      (m) =>
        m.clienteEmail === clienteEmailQuery ||
        m.clienteEmail === "geral@alphatv",
    );
  }

  return res.json({
    mensagens: filtradas,
    contatoAdmin: {
      whatsapp: configAdmin.whatsapp,
      telegram: configAdmin.telegram,
      entidade: configAdmin.entidade,
      referenciaBase: configAdmin.referenciaBase,
    },
  });
});

app.post("/api/suporte/mensagens", (req, res) => {
  const sessUser = req.session?.utilizador;
  if (!sessUser || !sessUser.id) {
    return res.status(401).json({ erro: "Não autenticado" });
  }

  const texto = String(req.body.texto || "").trim();
  if (!texto) {
    return res.status(400).json({ erro: "Mensagem vazia" });
  }

  const isAdmin = String(sessUser.role || "").toLowerCase() === "administrador";
  const clienteEmail = isAdmin
    ? String(req.body.clienteEmail || "geral@alphatv")
        .trim()
        .toLowerCase()
    : String(sessUser.email || "cliente@alphatv")
        .trim()
        .toLowerCase();

  const clienteNome = isAdmin
    ? String(req.body.clienteNome || clienteEmail).trim()
    : String(sessUser.nome || sessUser.email || "Cliente").trim();

  const novaMsg = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    remetente: isAdmin ? "admin" : "cliente",
    autorNome: isAdmin ? sessUser.nome || "Admin" : clienteNome,
    clienteEmail,
    clienteNome,
    texto,
    criadoEm: new Date().toISOString(),
  };

  mensagensSuporte.push(novaMsg);
  if (mensagensSuporte.length > 300) {
    mensagensSuporte.shift();
  }

  return res.status(201).json({ mensagem: novaMsg });
});

app.use("/", userRoutes);
app.use("/", videoRoutes);

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor a correr na porta ${PORT}`);
});
