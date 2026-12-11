const fs = require("fs");
const path = require("path");

let bcrypt = null;
try {
  bcrypt = require("bcryptjs");
} catch (e) {
  try {
    bcrypt = require("bcrypt");
  } catch (e2) {
    bcrypt = null;
  }
}

let User = null;
try {
  User = require("../models/User");
} catch (e) {
  console.error("Aviso: não foi possível carregar ../models/User:", e.message);
}

let Compra = null;
try {
  Compra = require("../models/Compra");
} catch (e) {
  console.error(
    "Aviso: não foi possível carregar ../models/Compra:",
    e.message,
  );
}

let alphaService = {};
try {
  alphaService = require("../services/alphaService");
} catch (e) {
  console.error(
    "Aviso: não foi possível carregar ../services/alphaService:",
    e.message,
  );
}

const METODOS_PAGAMENTO_PADRAO = alphaService.METODOS_PAGAMENTO_PADRAO || [
  { id: "mbway", tipo: "mbway", nome: "MB WAY", ativo: true },
  {
    id: "transferencia",
    tipo: "iban",
    nome: "Transferência Bancária (IBAN)",
    ativo: true,
  },
  { id: "pix", tipo: "pix", nome: "PIX", ativo: true },
  {
    id: "cartao_credito_debito",
    tipo: "cartao",
    nome: "Cartão de Crédito / Débito",
    ativo: true,
  },
];

const MOEDAS_WISE = alphaService.MOEDAS_WISE || [
  { codigo: "EUR", nome: "Euro (EUR)", simbolo: "€" },
  { codigo: "USD", nome: "Dólar Americano (USD)", simbolo: "$" },
  { codigo: "BRL", nome: "Real Brasileiro (BRL)", simbolo: "R$" },
];

const mensagensPrivadasMemoria = [];

function normalizarId(valor) {
  return valor ? String(valor).trim() : "";
}

function obterListaPlanosFallback(precosPlanos = {}) {
  const mapa = {
    30: "30 Dias",
    60: "60 Dias",
    90: "90 Dias",
    180: "180 Dias",
    270: "270 Dias",
    360: "360 Dias",
  };
  return Object.entries(mapa).map(([diasStr, nome]) => {
    const dias = Number(diasStr);
    const valorBase = Number(
      precosPlanos[dias] ?? precosPlanos[diasStr] ?? 9.99,
    );
    return { dias, nome, valorBase };
  });
}

function obterPlanoFallback(planoDias, precosPlanos = {}) {
  const dias = Number(planoDias);
  const lista = obterListaPlanosFallback(precosPlanos);
  return lista.find((p) => p.dias === dias) || lista[0];
}

function gerarCodigoPromocionalFallback() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function gerarCodigoReciboFallback() {
  return "REC-" + Date.now().toString(36).toUpperCase();
}

function gerarReferenciaPagamentoFallback(tipoMetodo, prefRef = "900") {
  const sufixo = String(Math.floor(100000 + Math.random() * 900000));
  return `${
    String(prefRef || "900")
      .replace(/\D/g, "")
      .slice(0, 3) || "900"
  }${sufixo}`;
}

function compraConfirmadaPeloAdminFallback(c) {
  return Boolean(
    c &&
    (c.confirmadoPorAdmin === true ||
      String(c.status || "").toLowerCase() === "confirmado"),
  );
}

const obterListaPlanos =
  alphaService.obterListaPlanos || obterListaPlanosFallback;
const obterPlano = alphaService.obterPlano || obterPlanoFallback;
const gerarCodigoPromocional =
  alphaService.gerarCodigoPromocional || gerarCodigoPromocionalFallback;
const gerarCodigoRecibo =
  alphaService.gerarCodigoRecibo || gerarCodigoReciboFallback;
const gerarReferenciaPagamento =
  alphaService.gerarReferenciaPagamento || gerarReferenciaPagamentoFallback;
const compraConfirmadaPeloAdmin =
  alphaService.compraConfirmadaPeloAdmin || compraConfirmadaPeloAdminFallback;

function isAdminRole(role) {
  return (
    String(role || "")
      .trim()
      .toLowerCase() === "administrador"
  );
}

function obterConfigGlobal(req) {
  const appCfg =
    req && req.app && req.app.locals ? req.app.locals.configAdmin : null;
  return (
    appCfg || {
      whatsapp: "",
      telegram: "",
      entidade: "21478",
      referenciaBase: "900123456",
      precosPlanos: {
        30: 9.99,
        60: 17.99,
        90: 24.99,
        180: 44.99,
        270: 64.99,
        360: 79.99,
      },
      metodosPagamento: METODOS_PAGAMENTO_PADRAO,
    }
  );
}

function extrairEmail(body) {
  return String(
    body?.email ?? body?.utilizador ?? body?.usuario ?? body?.user ?? "",
  )
    .trim()
    .toLowerCase();
}

function extrairSenha(body) {
  const valor =
    body?.password ??
    body?.senha ??
    body?.palavraPasse ??
    body?.pass ??
    body?.novaSenha ??
    "";
  return typeof valor === "string" ? valor : String(valor || "");
}

async function verificarSenhaUtilizador(user, senhaDigitada) {
  if (!user || !senhaDigitada) return false;

  if (typeof user.compararSenha === "function") {
    try {
      if (await user.compararSenha(senhaDigitada)) return true;
    } catch (e) {}
  }

  if (typeof user.matchPassword === "function") {
    try {
      if (await user.matchPassword(senhaDigitada)) return true;
    } catch (e) {}
  }

  const senhaGuardada = String(user.senha ?? user.password ?? "");
  if (!senhaGuardada) return false;

  if (/^\$2[aby]\$\d{2}\$/.test(senhaGuardada) && bcrypt) {
    try {
      return await bcrypt.compare(senhaDigitada, senhaGuardada);
    } catch (e) {
      return false;
    }
  }

  return senhaGuardada === senhaDigitada;
}

async function prepararSenhaParaGuardar(senhaPlana, userModel) {
  const limpa = String(senhaPlana || "");
  if (!limpa) return "";
  const temHookPreSave = Boolean(
    userModel &&
    userModel.schema &&
    Array.isArray(userModel.schema.s?.hooks?._pres?.get("save")) &&
    userModel.schema.s.hooks._pres.get("save").length > 0,
  );
  if (temHookPreSave || !bcrypt || /^\$2[aby]\$\d{2}\$/.test(limpa)) {
    return limpa;
  }
  return await bcrypt.hash(limpa, 10);
}

function htmlFallbackIndex(mensagemErro) {
  const erroHtml = mensagemErro
    ? `<div style="background:#7f1d1d;color:#fecaca;padding:10px 12px;border-radius:8px;margin-bottom:14px;font-size:0.86rem;">${String(mensagemErro)}</div>`
    : "";
  return `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>AlphaTV | Entrar</title>
  <style>
    * { box-sizing: border-box; }
    body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:#050811; color:#e2e8f0; font-family:Arial,Helvetica,sans-serif; padding:16px; }
    .box { width:100%; max-width:400px; background:#0b1324; border:1px solid #1e293b; border-radius:12px; padding:24px; }
    h1 { margin:0 0 18px 0; color:#38bdf8; font-size:1.35rem; }
    label { display:flex; flex-direction:column; gap:6px; margin-bottom:12px; font-size:0.85rem; color:#94a3b8; }
    input { background:#020617; color:#f8fafc; border:1px solid #334155; border-radius:8px; padding:10px 12px; font-size:0.92rem; }
    button { width:100%; background:#0284c7; color:#fff; border:none; border-radius:8px; padding:11px; font-weight:700; font-size:0.92rem; cursor:pointer; margin-top:6px; }
    button:hover { background:#0ea5e9; }
    .links { margin-top:14px; display:flex; justify-content:space-between; font-size:0.84rem; }
    .links a { color:#38bdf8; text-decoration:none; }
  </style>
</head>
<body>
  <div class="box">
    <h1>AlphaTV • Entrar</h1>
    ${erroHtml}
    <form action="/login" method="POST">
      <label>E-mail <input type="email" name="email" required placeholder="seu@email.com" /></label>
      <label>Palavra-passe <input type="password" name="senha" required placeholder="••••••••" /></label>
      <button type="submit">Entrar</button>
    </form>
    <div class="links">
      <a href="/cadastro">Criar conta</a>
      <a href="/player">Abrir Player</a>
    </div>
  </div>
</body>
</html>`;
}

function htmlFallbackRecuperarSenha(token, mensagemErro) {
  const erroHtml = mensagemErro
    ? `<div style="background:#7f1d1d;color:#fecaca;padding:10px 12px;border-radius:8px;margin-bottom:14px;font-size:0.86rem;">${String(mensagemErro)}</div>`
    : "";
  return `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>AlphaTV | Recuperar Senha</title>
  <style>
    * { box-sizing: border-box; }
    body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:#050811; color:#e2e8f0; font-family:Arial,Helvetica,sans-serif; padding:16px; }
    .box { width:100%; max-width:420px; background:#0b1324; border:1px solid #1e293b; border-radius:12px; padding:24px; }
    h1 { margin:0 0 18px 0; color:#38bdf8; font-size:1.3rem; }
    label { display:flex; flex-direction:column; gap:6px; margin-bottom:12px; font-size:0.85rem; color:#94a3b8; }
    input { background:#020617; color:#f8fafc; border:1px solid #334155; border-radius:8px; padding:10px 12px; font-size:0.92rem; }
    button { width:100%; background:#0284c7; color:#fff; border:none; border-radius:8px; padding:11px; font-weight:700; font-size:0.92rem; cursor:pointer; margin-top:6px; }
    button:hover { background:#0ea5e9; }
    .links { margin-top:14px; font-size:0.84rem; }
    .links a { color:#38bdf8; text-decoration:none; }
  </style>
</head>
<body>
  <div class="box">
    <h1>AlphaTV • Redefinir Senha</h1>
    ${erroHtml}
    <form action="/recuperar-senha" method="POST">
      <input type="hidden" name="token" value="${String(token || "")}" />
      <label>E-mail <input type="email" name="email" required placeholder="seu@email.com" /></label>
      <label>Nova palavra-passe <input type="password" name="novaSenha" required placeholder="Nova palavra-passe" /></label>
      <button type="submit">Guardar nova palavra-passe</button>
    </form>
    <div class="links">
      <a href="/login">Voltar ao login</a>
    </div>
  </div>
</body>
</html>`;
}

function renderizarIndexSeguro(req, res, mensagemErro = null) {
  const cfg = obterConfigGlobal(req);
  const dadosView = {
    erro: mensagemErro,
    sucesso: null,
    utilizador: null,
    configAdmin: cfg,
    planos: obterListaPlanos(cfg.precosPlanos),
    moedasWise: MOEDAS_WISE,
  };

  return res.render("index", dadosView, (err, html) => {
    if (err) {
      console.error(
        "Erro ao renderizar index.ejs, usando fallback:",
        err.message,
      );
      return res.status(200).send(htmlFallbackIndex(mensagemErro));
    }
    return res.status(200).send(html);
  });
}

async function mostrarLogin(req, res) {
  try {
    if (req.session && req.session.utilizador && req.session.utilizador.id) {
      if (isAdminRole(req.session.utilizador.role)) {
        return res.redirect("/admin");
      }
      return res.redirect("/player");
    }

    const mensagemErro =
      req.query && req.query.expirado
        ? "A sessão expirou por inatividade."
        : null;
    return renderizarIndexSeguro(req, res, mensagemErro);
  } catch (erro) {
    console.error("Erro em mostrarLogin:", erro);
    return res
      .status(200)
      .send(htmlFallbackIndex("Erro ao carregar ecrã de entrada."));
  }
}

async function processarLogin(req, res) {
  try {
    const email = extrairEmail(req.body);
    const senha = extrairSenha(req.body);

    if (!email || !senha) {
      return renderizarIndexSeguro(
        req,
        res,
        "Preencha o e-mail e a palavra-passe.",
      );
    }

    if (!User) {
      return renderizarIndexSeguro(
        req,
        res,
        "Modelo de utilizador indisponível.",
      );
    }

    const user = await User.findOne({ email });
    if (!user) {
      return renderizarIndexSeguro(
        req,
        res,
        "E-mail ou palavra-passe incorretos.",
      );
    }

    const senhaValida = await verificarSenhaUtilizador(user, senha);
    if (!senhaValida) {
      return renderizarIndexSeguro(
        req,
        res,
        "E-mail ou palavra-passe incorretos.",
      );
    }

    req.session = req.session || {};
    req.session.utilizador = {
      id: String(user._id),
      nome: user.nome || email,
      email: user.email,
      role: user.role || "utilizador",
    };

    if (isAdminRole(user.role)) {
      req.session.adminUltimaAtividade = Date.now();
      return res.redirect("/admin");
    }

    return res.redirect("/player");
  } catch (erro) {
    console.error("Erro em processarLogin:", erro);
    return renderizarIndexSeguro(req, res, "Erro ao iniciar sessão.");
  }
}

async function mostrarCadastro(req, res) {
  try {
    return res.render("cadastro", {
      erro: null,
      configAdmin: obterConfigGlobal(req),
    });
  } catch (erro) {
    console.error("Erro em mostrarCadastro:", erro);
    return res.status(500).send("Erro ao abrir ecrã de registo.");
  }
}

function resolverEnumSeguro(userModel, caminho, candidatos, fallbackSemEnum) {
  const pathSchema =
    userModel && userModel.schema && typeof userModel.schema.path === "function"
      ? userModel.schema.path(caminho)
      : null;

  const enumValues =
    pathSchema &&
    Array.isArray(pathSchema.enumValues) &&
    pathSchema.enumValues.length > 0
      ? pathSchema.enumValues
      : null;

  if (!enumValues) {
    return fallbackSemEnum;
  }

  for (const cand of candidatos) {
    if (enumValues.includes(cand)) {
      return cand;
    }
  }

  if (
    typeof pathSchema.defaultValue !== "undefined" &&
    typeof pathSchema.defaultValue !== "function"
  ) {
    return pathSchema.defaultValue;
  }

  return enumValues[0];
}

function clienteQuerJson(req) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  const accept = String(req.headers["accept"] || "").toLowerCase();
  return (
    req.xhr ||
    contentType.includes("application/json") ||
    (accept.includes("application/json") && !accept.includes("text/html"))
  );
}

async function processarCadastro(req, res) {
  const querJson = clienteQuerJson(req);

  const responderErro = (statusCode, mensagem) => {
    if (querJson) {
      return res.status(statusCode).json({
        ok: false,
        message: mensagem,
      });
    }
    return res.status(statusCode).render("cadastro", {
      erro: mensagem,
      configAdmin: obterConfigGlobal(req),
    });
  };

  try {
    const nome = String(req.body?.nome || "").trim();
    const email = extrairEmail(req.body);
    const senha = extrairSenha(req.body);

    if (!nome || !email || !senha) {
      return responderErro(400, "Preencha nome, e-mail e palavra-passe.");
    }

    if (!User) {
      return responderErro(500, "Modelo de utilizador indisponível.");
    }

    const existente = await User.findOne({ email });
    if (existente) {
      return responderErro(409, "Já existe uma conta com este e-mail.");
    }

    const senhaFinal = await prepararSenhaParaGuardar(senha, User);

    let codigoPromocional = gerarCodigoPromocional();
    for (let i = 0; i < 5; i++) {
      const colisao = await User.findOne({ codigoPromocional }).lean();
      if (!colisao) break;
      codigoPromocional = gerarCodigoPromocional();
    }

    const roleSeguro = resolverEnumSeguro(
      User,
      "role",
      ["utilizador", "usuario", "user"],
      "utilizador",
    );

    const statusSubscricaoSeguro = resolverEnumSeguro(
      User,
      "statusSubscricao",
      ["inativo", "inativa", "pendente", "sem_subscricao", "expirado"],
      "inativo",
    );

    const dadosNovoUser = {
      nome,
      email,
      senha: senhaFinal,
      password: senhaFinal,
      role: roleSeguro,
      codigoPromocional,
      codigoPromocionalLiberado: false,
      historicoCompras: [],
    };

    const temPathStatusSubscricao = Boolean(
      User &&
      User.schema &&
      typeof User.schema.path === "function" &&
      User.schema.path("statusSubscricao"),
    );
    if (temPathStatusSubscricao && statusSubscricaoSeguro !== undefined) {
      dadosNovoUser.statusSubscricao = statusSubscricaoSeguro;
    }

    const novoUser = await User.create(dadosNovoUser);

    req.session = req.session || {};
    req.session.utilizador = {
      id: String(novoUser._id),
      nome: novoUser.nome,
      email: novoUser.email,
      role: novoUser.role || roleSeguro,
    };

    if (typeof req.session.save === "function") {
      await new Promise((resolve, reject) => {
        req.session.save((err) => (err ? reject(err) : resolve()));
      });
    }

    if (querJson) {
      return res.status(201).json({
        ok: true,
        message: "Conta criada com sucesso!",
        redirectUrl: "/player",
      });
    }

    return res.redirect("/player");
  } catch (erro) {
    console.error("Erro em processarCadastro:", erro);

    if (erro && erro.code === 11000) {
      const campo =
        Object.keys(erro.keyPattern || erro.keyValue || {})[0] || "dado";
      return responderErro(409, `Já existe um registo com este ${campo}.`);
    }

    if (erro && erro.name === "ValidationError") {
      const detalhes = Object.values(erro.errors || {})
        .map((e) => e.message)
        .join("; ");
      return responderErro(
        400,
        detalhes || "Dados inválidos para criação de conta.",
      );
    }

    return responderErro(
      500,
      `Erro ao criar conta: ${erro && erro.message ? erro.message : "falha interna"}`,
    );
  }
}

function exigirAdminJsonOuRedirect(req, res, querJson) {
  const sessUser = req.session && req.session.utilizador;
  if (!sessUser || !sessUser.id) {
    if (querJson) {
      return res.status(401).json({ ok: false, message: "Sessão expirada." });
    }
    return res.redirect("/");
  }
  if (!isAdminRole(sessUser.role)) {
    if (querJson) {
      return res.status(403).json({ ok: false, message: "Acesso negado." });
    }
    return res.redirect("/player");
  }
  return null;
}

async function apagarUtilizador(req, res) {
  const querJson = clienteQuerJson(req);
  const bloqueio = exigirAdminJsonOuRedirect(req, res, querJson);
  if (bloqueio) return bloqueio;

  try {
    const idAlvo = normalizarId(req.params.id);
    if (!idAlvo || !User) {
      if (querJson) {
        return res
          .status(400)
          .json({ ok: false, message: "Utilizador inválido." });
      }
      return res.redirect("/admin");
    }

    if (String(req.session.utilizador.id) === idAlvo) {
      if (querJson) {
        return res
          .status(400)
          .json({
            ok: false,
            message: "Não pode apagar a própria conta admin.",
          });
      }
      return res.redirect("/admin");
    }

    const apagado = await User.findByIdAndDelete(idAlvo);
    if (!apagado) {
      if (querJson) {
        return res
          .status(404)
          .json({ ok: false, message: "Utilizador não encontrado." });
      }
      return res.redirect("/admin");
    }

    if (Compra) {
      try {
        await Compra.deleteMany({ utilizadorId: idAlvo });
      } catch (e) {}
    }

    for (let i = mensagensPrivadasMemoria.length - 1; i >= 0; i--) {
      if (normalizarId(mensagensPrivadasMemoria[i].conversaComId) === idAlvo) {
        mensagensPrivadasMemoria.splice(i, 1);
      }
    }

    if (querJson) {
      return res.json({
        ok: true,
        message: "Utilizador apagado com sucesso.",
        id: idAlvo,
      });
    }
    return res.redirect("/admin");
  } catch (erro) {
    console.error("Erro em apagarUtilizador:", erro);
    if (querJson) {
      return res
        .status(500)
        .json({ ok: false, message: "Erro ao apagar utilizador." });
    }
    return res.redirect("/admin");
  }
}

async function disponibilizarCodigoUtilizador(req, res) {
  const querJson = clienteQuerJson(req);
  const bloqueio = exigirAdminJsonOuRedirect(req, res, querJson);
  if (bloqueio) return bloqueio;

  try {
    const idAlvo = normalizarId(req.params.id);
    const user = User ? await User.findById(idAlvo) : null;
    if (!user) {
      if (querJson) {
        return res
          .status(404)
          .json({ ok: false, message: "Utilizador não encontrado." });
      }
      return res.redirect("/admin");
    }

    if (!user.codigoPromocional) {
      user.codigoPromocional = gerarCodigoPromocional();
    }
    user.codigoPromocionalLiberado = true;
    await user.save();

    if (querJson) {
      return res.json({
        ok: true,
        codigoPromocional: user.codigoPromocional,
        codigoPromocionalLiberado: true,
      });
    }
    return res.redirect("/admin");
  } catch (erro) {
    console.error("Erro em disponibilizarCodigoUtilizador:", erro);
    if (querJson) {
      return res
        .status(500)
        .json({ ok: false, message: "Erro ao disponibilizar código." });
    }
    return res.redirect("/admin");
  }
}

async function removerCodigoUtilizador(req, res) {
  const querJson = clienteQuerJson(req);
  const bloqueio = exigirAdminJsonOuRedirect(req, res, querJson);
  if (bloqueio) return bloqueio;

  try {
    const idAlvo = normalizarId(req.params.id);
    const user = User ? await User.findById(idAlvo) : null;
    if (!user) {
      if (querJson) {
        return res
          .status(404)
          .json({ ok: false, message: "Utilizador não encontrado." });
      }
      return res.redirect("/admin");
    }

    user.codigoPromocionalLiberado = false;
    user.codigoPromocional = "";
    await user.save();

    if (querJson) {
      return res.json({
        ok: true,
        codigoPromocional: "",
        codigoPromocionalLiberado: false,
      });
    }
    return res.redirect("/admin");
  } catch (erro) {
    console.error("Erro em removerCodigoUtilizador:", erro);
    if (querJson) {
      return res
        .status(500)
        .json({ ok: false, message: "Erro ao remover código." });
    }
    return res.redirect("/admin");
  }
}

async function obterMensagensChat(req, res) {
  const sessUser = req.session && req.session.utilizador;
  if (!sessUser || !sessUser.id) {
    return res.status(401).json({ ok: false, message: "Não autenticado." });
  }

  const ehAdmin = isAdminRole(sessUser.role);
  const alvoId = ehAdmin
    ? normalizarId(req.query.utilizadorId || req.query.clienteId)
    : normalizarId(sessUser.id);

  if (!alvoId) {
    return res.json({ ok: true, mensagens: [] });
  }

  const filtradas = mensagensPrivadasMemoria.filter(
    (m) => normalizarId(m.conversaComId) === alvoId,
  );

  return res.json({ ok: true, mensagens: filtradas });
}

async function enviarMensagemChat(req, res) {
  const sessUser = req.session && req.session.utilizador;
  if (!sessUser || !sessUser.id) {
    return res.status(401).json({ ok: false, message: "Não autenticado." });
  }

  const texto = String(req.body?.mensagem || req.body?.texto || "").trim();
  if (!texto) {
    return res
      .status(400)
      .json({ ok: false, message: "Escreva uma mensagem antes de enviar." });
  }

  const ehAdmin = isAdminRole(sessUser.role);
  const destinatarioId = ehAdmin
    ? normalizarId(
        req.body?.destinatarioId ||
          req.body?.utilizadorId ||
          req.body?.clienteId,
      )
    : normalizarId(sessUser.id);

  if (!destinatarioId) {
    return res.status(400).json({
      ok: false,
      message: "Selecione um cliente específico para conversar no individual.",
    });
  }

  let nomeAlvo = sessUser.nome || sessUser.email || "Cliente";
  let emailAlvo = sessUser.email || "";

  if (User) {
    try {
      const uAlvo = await User.findById(destinatarioId).lean();
      if (uAlvo) {
        nomeAlvo = uAlvo.nome || nomeAlvo;
        emailAlvo = uAlvo.email || emailAlvo;
      }
    } catch (e) {}
  }

  const novaMsg = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    conversaComId: destinatarioId,
    destinatarioId,
    nomeAlvo,
    emailAlvo,
    remetenteId: normalizarId(sessUser.id),
    remetenteNome: ehAdmin
      ? "Admin"
      : sessUser.nome || sessUser.email || "Utilizador",
    deAdmin: ehAdmin,
    texto,
    criadoEm: new Date().toISOString(),
  };

  mensagensPrivadasMemoria.push(novaMsg);

  return res.status(201).json({ ok: true, mensagem: novaMsg });
}

function logout(req, res) {
  if (!req.session || typeof req.session.destroy !== "function") {
    return res.redirect("/");
  }
  return req.session.destroy(() => res.redirect("/"));
}

async function mostrarRecuperarSenha(req, res) {
  try {
    const token = String((req.query && req.query.token) || "").trim();
    const dadosView = {
      token,
      erro: null,
      sucesso: null,
      utilizador: null,
      configAdmin: obterConfigGlobal(req),
    };

    return res.render("nova-senha", dadosView, (err, html) => {
      if (err) {
        return res.status(200).send(htmlFallbackRecuperarSenha(token, null));
      }
      return res.status(200).send(html);
    });
  } catch (erro) {
    console.error("Erro em mostrarRecuperarSenha:", erro);
    return res
      .status(200)
      .send(
        htmlFallbackRecuperarSenha(
          "",
          "Erro ao carregar recuperação de senha.",
        ),
      );
  }
}

async function processarRecuperarSenha(req, res) {
  try {
    const email = extrairEmail(req.body);
    const novaSenha = extrairSenha(req.body);

    if (!email || !novaSenha) {
      return res
        .status(200)
        .send(
          htmlFallbackRecuperarSenha(
            req.body?.token || "",
            "Preencha o e-mail e a nova palavra-passe.",
          ),
        );
    }

    if (!User) {
      return res
        .status(200)
        .send(
          htmlFallbackRecuperarSenha(
            req.body?.token || "",
            "Modelo de utilizador indisponível.",
          ),
        );
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res
        .status(200)
        .send(
          htmlFallbackRecuperarSenha(
            req.body?.token || "",
            "Utilizador não encontrado para este e-mail.",
          ),
        );
    }

    user.senha = await prepararSenhaParaGuardar(novaSenha, User);
    await user.save();

    return res.redirect("/login");
  } catch (erro) {
    console.error("Erro em processarRecuperarSenha:", erro);
    return res
      .status(200)
      .send(
        htmlFallbackRecuperarSenha(
          req.body?.token || "",
          "Erro ao redefinir palavra-passe.",
        ),
      );
  }
}

async function recuperarConta(req, res) {
  try {
    const email = extrairEmail(req.body);
    const user = User ? await User.findOne({ email }) : null;
    return renderizarIndexSeguro(
      req,
      res,
      user
        ? "Pedido de recuperação registado para este e-mail."
        : "Se o e-mail existir no sistema, receberá as instruções.",
    );
  } catch (erro) {
    console.error("Erro em recuperarConta:", erro);
    return res.redirect("/");
  }
}

async function redefinirSenha(req, res) {
  try {
    const email = extrairEmail(req.body);
    const novaSenha = extrairSenha(req.body);
    if (!email || !novaSenha || !User) return res.redirect("/");

    const user = await User.findOne({ email });
    if (user) {
      user.senha = await prepararSenhaParaGuardar(novaSenha, User);
      await user.save();
    }
    return res.redirect("/");
  } catch (erro) {
    console.error("Erro em redefinirSenha:", erro);
    return res.redirect("/");
  }
}

async function definirPin(req, res) {
  try {
    const sessId = req.session?.utilizador?.id;
    if (!sessId || !User) return res.redirect("/");

    const pin = String(req.body?.pin || "")
      .replace(/\D/g, "")
      .slice(0, 4);
    const user = await User.findById(sessId);
    if (user && pin.length === 4) {
      user.pinBloqueio = pin;
      await user.save();
    }
    return res.redirect("/player");
  } catch (erro) {
    console.error("Erro em definirPin:", erro);
    return res.redirect("/player");
  }
}

async function verificarPin(req, res) {
  try {
    const sessId = req.session?.utilizador?.id;
    if (!sessId || !User) return res.status(401).json({ ok: false });

    const pin = String(req.body?.pin || "").trim();
    const user = await User.findById(sessId);
    const valido = Boolean(
      user && (!user.pinBloqueio || user.pinBloqueio === pin),
    );
    return res.json({ ok: valido });
  } catch (erro) {
    return res.status(500).json({ ok: false });
  }
}

async function aplicarCodigoPromocional(req, res) {
  try {
    const sessId = req.session?.utilizador?.id;
    if (!sessId || !User) return res.redirect("/");

    const codigo = String(req.body?.codigoPromocional || "").trim();
    if (!codigo) {
      return res.redirect(
        "/subscricao?erro=" +
          encodeURIComponent("Introduza um código promocional."),
      );
    }

    const dono = await User.findOne({
      codigoPromocional: codigo,
      codigoPromocionalLiberado: true,
    });

    if (!dono) {
      return res.redirect(
        "/subscricao?erro=" +
          encodeURIComponent(
            "Código promocional não disponibilizado pelo Admin.",
          ),
      );
    }

    req.session.codigoPromocionalValidado = codigo;
    return res.redirect("/subscricao");
  } catch (erro) {
    console.error("Erro em aplicarCodigoPromocional:", erro);
    return res.redirect("/subscricao");
  }
}

function lerCanaisM3U() {
  try {
    const pastaCanais = path.join(__dirname, "..", "canais");
    if (!fs.existsSync(pastaCanais)) return [];

    const ficheiros = fs.readdirSync(pastaCanais);
    const arquivoM3u = ficheiros.find(
      (f) =>
        /\.(m3u8?|txt)$/i.test(f) ||
        f.toLowerCase().includes("my-iptv-channels"),
    );
    if (!arquivoM3u) return [];

    const conteudo = fs.readFileSync(
      path.join(pastaCanais, arquivoM3u),
      "utf8",
    );
    const linhas = conteudo.split(/\r?\n/);
    const canais = [];
    let infoAtual = null;

    for (const linhaRaw of linhas) {
      const linha = linhaRaw.trim();
      if (!linha) continue;

      if (linha.startsWith("#EXTINF:")) {
        const matchGrupo = linha.match(/group-title="([^"]*)"/i);
        const partesVirgula = linha.split(",");
        const nome =
          partesVirgula.length > 1
            ? partesVirgula.slice(1).join(",").trim()
            : "Canal " + (canais.length + 1);

        infoAtual = {
          nome,
          grupo: matchGrupo && matchGrupo[1] ? matchGrupo[1].trim() : "General",
        };
      } else if (!linha.startsWith("#") && infoAtual) {
        canais.push({
          id: canais.length + 1,
          nome: infoAtual.nome,
          grupo: infoAtual.grupo,
          url: linha,
        });
        infoAtual = null;
      }
    }

    return canais;
  } catch (e) {
    console.error("Erro ao ler ficheiro M3U:", e.message);
    return [];
  }
}

async function mostrarPlayer(req, res) {
  try {
    const sessId = req.session?.utilizador?.id;
    if (!sessId || !User) return res.redirect("/");

    const user = await User.findById(sessId).lean();
    if (!user) return res.redirect("/");

    const canaisM3u = lerCanaisM3U();

    return res.render("player", {
      utilizador: user,
      configAdmin: obterConfigGlobal(req),
      canaisServidor: canaisM3u,
    });
  } catch (erro) {
    console.error("Erro em mostrarPlayer:", erro);
    return res.redirect("/");
  }
}

async function mostrarSubscricao(req, res) {
  try {
    const cfg = obterConfigGlobal(req);
    const planosAtualizados = obterListaPlanos(cfg.precosPlanos);
    const metodosRaw =
      Array.isArray(cfg.metodosPagamento) && cfg.metodosPagamento.length > 0
        ? cfg.metodosPagamento.filter((m) => m && m.ativo !== false)
        : METODOS_PAGAMENTO_PADRAO;

    const temCartao = metodosRaw.some((m) => {
      const texto =
        `${m.id || ""} ${m.tipo || ""} ${m.nome || ""}`.toLowerCase();
      return (
        texto.includes("cartao") ||
        texto.includes("cartão") ||
        texto.includes("credito") ||
        texto.includes("crédito") ||
        texto.includes("debito") ||
        texto.includes("débito")
      );
    });

    const metodosAtivos = temCartao
      ? metodosRaw
      : [
          ...metodosRaw,
          {
            id: "cartao_credito_debito",
            tipo: "cartao",
            nome: "Cartão de Crédito / Débito",
            entidade: cfg.entidade || "21478",
            referencia: cfg.referenciaBase || "900123456",
            ativo: true,
          },
        ];

    const sessId = req.session?.utilizador?.id;
    let user = null;
    if (sessId && User) {
      try {
        user = await User.findById(sessId);
      } catch (e) {}
    }

    if (!user) {
      user = {
        _id: null,
        nome: "Visitante",
        email: "",
        role: "utilizador",
        statusSubscricao: "inativo",
        pagoAte: null,
        codigoPromocional: "",
        historicoCompras: [],
      };
    }

    let codigosDisponibilizadosAdmin = [];
    if (User) {
      try {
        const usersComCodigo = await User.find(
          {
            codigoPromocionalLiberado: true,
            codigoPromocional: { $nin: [null, ""] },
          },
          { codigoPromocional: 1, _id: 0 },
        ).lean();

        codigosDisponibilizadosAdmin = usersComCodigo
          .map((u) => String(u.codigoPromocional || "").trim())
          .filter(Boolean);
      } catch (e) {}
    }

    let comprasPendentes = [];
    if (Compra && user._id) {
      try {
        comprasPendentes = await Compra.find({
          utilizadorId: user._id,
          status: "pendente",
        }).sort({ criadoEm: -1 });
      } catch (e) {}
    }

    const historicoConfirmadoAdmin = (user.historicoCompras || []).filter((c) =>
      compraConfirmadaPeloAdmin(c),
    );

    return res.render("subscricao", {
      utilizador: user,
      planos: planosAtualizados,
      metodos: metodosAtivos,
      moedasWise: MOEDAS_WISE,
      configAdmin: cfg,
      codigosDisponibilizadosAdmin,
      comprasPendentes,
      historicoCompras: [...historicoConfirmadoAdmin].reverse(),
      erro: req.query && req.query.erro ? String(req.query.erro) : null,
    });
  } catch (erro) {
    console.error("Erro ao carregar /subscricao:", erro);
    return res.redirect("/player");
  }
}

async function iniciarPagamento(req, res) {
  try {
    const sessId = req.session?.utilizador?.id;
    if (!sessId || !User || !Compra) return res.redirect("/");

    const cfg = obterConfigGlobal(req);
    const {
      planoDias,
      metodoPagamento,
      codigoPromocional,
      moedaPreferida,
      taxaCambioOntem,
      dataCambioOntem,
      cartaoNumero,
      cartaoNome,
      cartaoValidade,
      cartaoCvv,
    } = req.body || {};

    const plano = obterPlano(planoDias, cfg.precosPlanos);
    if (!plano) return res.redirect("/subscricao");

    const metodoObj = (cfg.metodosPagamento || []).find(
      (m) => m.id === metodoPagamento,
    );
    const nomeMetodo = metodoObj
      ? metodoObj.nome
      : String(metodoPagamento || "Pagamento");
    const tipoMetodo = String(
      (metodoObj && metodoObj.tipo) || metodoPagamento || "",
    ).toLowerCase();
    const entidadeMetodo =
      (metodoObj && metodoObj.entidade) || cfg.entidade || "21478";
    const chavePixMetodo = (metodoObj && metodoObj.chavePix) || "";
    const mbwayMetodo = (metodoObj && metodoObj.numeroMbway) || "";
    const ibanMetodo = (metodoObj && metodoObj.iban) || "";

    if (tipoMetodo.includes("cartao") || tipoMetodo.includes("cartão")) {
      const numLimpo = String(cartaoNumero || "").replace(/\D/g, "");
      const cvvLimpo = String(cartaoCvv || "").replace(/\D/g, "");
      const valLimpa = String(cartaoValidade || "").trim();
      if (numLimpo.length < 12 || !valLimpa || cvvLimpo.length < 3) {
        return res.redirect(
          "/subscricao?erro=" +
            encodeURIComponent(
              "Preencha o Número do Cartão, Validade (MM/YY) e CVV.",
            ),
        );
      }
    }

    const user = await User.findById(sessId);
    if (!user) return res.redirect("/");

    let desconto = 0;
    let codigoAplicado = null;

    if (codigoPromocional && String(codigoPromocional).trim() !== "") {
      const codLimpo = String(codigoPromocional).trim();
      const donoCodigo = await User.findOne({
        codigoPromocional: codLimpo,
        codigoPromocionalLiberado: true,
      });
      if (donoCodigo) {
        codigoAplicado = codLimpo;
        desconto = Number((plano.valorBase * 0.1).toFixed(2));
      } else {
        return res.redirect(
          "/subscricao?erro=" +
            encodeURIComponent(
              "Código promocional inválido ou não disponibilizado pelo admin.",
            ),
        );
      }
    }

    const valorFinal = Number(
      Math.max(0.5, plano.valorBase - desconto).toFixed(2),
    );
    const moedaSel = String(moedaPreferida || "EUR").toUpperCase();
    const taxaNum = Number(taxaCambioOntem) > 0 ? Number(taxaCambioOntem) : 1;
    const valorConvertido = Number((valorFinal * taxaNum).toFixed(2));

    const codigoRecibo = gerarCodigoRecibo();
    const prefRef =
      (metodoObj && metodoObj.referencia) || cfg.referenciaBase || "900";
    const referenciaPagamento = gerarReferenciaPagamento(tipoMetodo, prefRef);
    const cartaoFinal4 = String(cartaoNumero || "")
      .replace(/\D/g, "")
      .slice(-4);

    await Compra.create({
      utilizadorId: user._id,
      nomeUtilizador: user.nome,
      emailUtilizador: user.email,
      codigoRecibo,
      planoDias: plano.dias,
      nomePlano: plano.nome,
      valorBase: plano.valorBase,
      desconto,
      valorFinal,
      moeda: "EUR",
      moedaConvertida: moedaSel,
      taxaCambioOntem: taxaNum,
      dataCambioOntem: String(dataCambioOntem || ""),
      valorConvertido,
      metodoPagamento: nomeMetodo,
      entidadePagamento: entidadeMetodo,
      referenciaPagamento,
      chavePix: chavePixMetodo,
      numeroMbway: mbwayMetodo,
      iban: ibanMetodo,
      cartaoResumo: cartaoFinal4
        ? `${String(cartaoNome || "Cartão").trim()} •••• ${cartaoFinal4} (${String(cartaoValidade || "").trim()})`
        : "",
      codigoPromocionalUsado: codigoAplicado,
      status: "pendente",
      confirmadoPorAdmin: false,
      criadoEm: new Date(),
    });

    return res.redirect("/subscricao");
  } catch (erro) {
    console.error("Erro ao iniciar pagamento:", erro);
    return res.redirect("/subscricao");
  }
}

async function confirmarPagamento(req, res) {
  try {
    const sessUser = req.session?.utilizador;
    if (!sessUser || !sessUser.id || !User || !Compra) return res.redirect("/");

    if (!isAdminRole(sessUser.role)) {
      return res.redirect("/subscricao");
    }

    const codigo = decodeURIComponent(
      String(req.params.codigoRecibo || ""),
    ).trim();
    const compra = await Compra.findOne({ codigoRecibo: codigo });
    if (!compra) return res.redirect("/admin");

    const user = await User.findById(compra.utilizadorId);
    if (!user) return res.redirect("/admin");

    const agora = new Date();
    const baseData =
      user.statusSubscricao === "ativo" &&
      user.pagoAte &&
      new Date(user.pagoAte) > agora
        ? new Date(user.pagoAte).getTime()
        : agora.getTime();
    const validoAte = new Date(
      baseData + Number(compra.planoDias || 30) * 24 * 60 * 60 * 1000,
    );

    await Compra.updateOne(
      { _id: compra._id },
      {
        $set: {
          status: "confirmado",
          confirmadoPorAdmin: true,
          confirmadoPorAdminId: sessUser.id,
          confirmadoEm: agora,
          validoAte,
        },
      },
    );

    user.statusSubscricao = "ativo";
    user.pagoAte = validoAte;

    const registoRecibo = {
      codigoRecibo: compra.codigoRecibo,
      planoDias: compra.planoDias,
      nomePlano: compra.nomePlano,
      valorBase: compra.valorBase,
      desconto: compra.desconto,
      valorFinal: compra.valorFinal,
      moeda: compra.moeda || "EUR",
      metodoPagamento: compra.metodoPagamento,
      entidadePagamento: compra.entidadePagamento || "21478",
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

    const indiceExistente = (user.historicoCompras || []).findIndex(
      (c) => c.codigoRecibo === compra.codigoRecibo,
    );
    if (indiceExistente >= 0) {
      user.historicoCompras[indiceExistente] = registoRecibo;
    } else {
      user.historicoCompras.push(registoRecibo);
    }
    await user.save();

    return res.redirect("/admin");
  } catch (erro) {
    console.error("Erro ao confirmar pagamento:", erro);
    return res.redirect("/admin");
  }
}

async function verRecibo(req, res) {
  try {
    const sessUser = req.session?.utilizador;
    if (!sessUser || !sessUser.id || !Compra) return res.redirect("/");

    const codigo = decodeURIComponent(
      String(req.params.codigoRecibo || ""),
    ).trim();
    const compra = await Compra.findOne({ codigoRecibo: codigo }).lean();
    if (!compra) return res.redirect("/subscricao");

    const ehAdmin = isAdminRole(sessUser.role);
    const ehDono = String(compra.utilizadorId) === String(sessUser.id);
    if (!ehAdmin && !ehDono) return res.redirect("/subscricao");

    return res.render("recibo", {
      utilizador: sessUser,
      compra,
    });
  } catch (erro) {
    console.error("Erro em verRecibo:", erro);
    return res.redirect("/subscricao");
  }
}

module.exports = {
  mostrarLogin,
  processarLogin,
  mostrarCadastro,
  processarCadastro,
  apagarUtilizador,
  disponibilizarCodigoUtilizador,
  removerCodigoUtilizador,
  obterMensagensChat,
  enviarMensagemChat,
  logout,
  mostrarRecuperarSenha,
  processarRecuperarSenha,
  recuperarConta,
  redefinirSenha,
  definirPin,
  verificarPin,
  aplicarCodigoPromocional,
  mostrarPlayer,
  mostrarSubscricao,
  iniciarPagamento,
  confirmarPagamento,
  verRecibo,
};
