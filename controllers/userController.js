const User = require("../models/User");
const Compra = require("../models/Compra");
const {
  METODOS_PAGAMENTO_PADRAO,
  MOEDAS_WISE,
  obterListaPlanos,
  obterPlano,
  gerarCodigoPromocional,
  gerarCodigoRecibo,
  gerarReferenciaPagamento,
  compraConfirmadaPeloAdmin,
} = require("../services/alphaService");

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
      console.error("Erro ao renderizar index.ejs:", err);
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
    const email = String(req.body.email || "")
      .trim()
      .toLowerCase();
    const senha = String(req.body.senha || "");

    if (!email || !senha) {
      return renderizarIndexSeguro(
        req,
        res,
        "Preencha o e-mail e a palavra-passe.",
      );
    }

    const user = await User.findOne({ email });
    if (!user) {
      return renderizarIndexSeguro(req, res, "Credenciais inválidas.");
    }

    const senhaValida =
      typeof user.compararSenha === "function"
        ? await user.compararSenha(senha)
        : String(user.senha || user.password || "") === senha;

    if (!senhaValida) {
      return renderizarIndexSeguro(req, res, "Credenciais inválidas.");
    }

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

async function processarCadastro(req, res) {
  try {
    const nome = String(req.body.nome || "").trim();
    const email = String(req.body.email || "")
      .trim()
      .toLowerCase();
    const senha = String(req.body.senha || "");

    if (!nome || !email || !senha) {
      return res.render("cadastro", {
        erro: "Preencha nome, e-mail e palavra-passe.",
        configAdmin: obterConfigGlobal(req),
      });
    }

    const existente = await User.findOne({ email });
    if (existente) {
      return res.render("cadastro", {
        erro: "Já existe uma conta com este e-mail.",
        configAdmin: obterConfigGlobal(req),
      });
    }

    const novoUser = await User.create({
      nome,
      email,
      senha,
      role: "utilizador",
      statusSubscricao: "inativo",
      codigoPromocional: gerarCodigoPromocional(),
      codigoPromocionalLiberado: false,
      historicoCompras: [],
    });

    req.session.utilizador = {
      id: String(novoUser._id),
      nome: novoUser.nome,
      email: novoUser.email,
      role: novoUser.role,
    };

    return res.redirect("/player");
  } catch (erro) {
    console.error("Erro em processarCadastro:", erro);
    return res.render("cadastro", {
      erro: "Erro ao criar conta.",
      configAdmin: obterConfigGlobal(req),
    });
  }
}

function logout(req, res) {
  if (!req.session) return res.redirect("/");
  return req.session.destroy(() => {
    return res.redirect("/");
  });
}

async function recuperarConta(req, res) {
  try {
    const email = String(req.body.email || "")
      .trim()
      .toLowerCase();
    const user = await User.findOne({ email });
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
    const email = String(req.body.email || "")
      .trim()
      .toLowerCase();
    const novaSenha = String(req.body.novaSenha || "");
    if (!email || !novaSenha) return res.redirect("/");

    const user = await User.findOne({ email });
    if (user) {
      user.senha = novaSenha;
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
    if (!sessId) return res.redirect("/");

    const pin = String(req.body.pin || "")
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
    if (!sessId) return res.status(401).json({ ok: false });

    const pin = String(req.body.pin || "").trim();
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
    if (!sessId) return res.redirect("/");

    const codigo = String(req.body.codigoPromocional || "").trim();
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

async function mostrarPlayer(req, res) {
  try {
    const sessId = req.session?.utilizador?.id;
    if (!sessId) return res.redirect("/");

    const user = await User.findById(sessId).lean();
    if (!user) return res.redirect("/");

    const cfg = obterConfigGlobal(req);
    return res.render("player", {
      utilizador: user,
      configAdmin: cfg,
    });
  } catch (erro) {
    console.error("Erro em mostrarPlayer:", erro);
    return res.redirect("/");
  }
}

async function mostrarSubscricao(req, res) {
  try {
    const sessId = req.session?.utilizador?.id;
    if (!sessId) return res.redirect("/");

    const user = await User.findById(sessId);
    if (!user) return res.redirect("/");

    const cfg = obterConfigGlobal(req);
    const planosAtualizados = obterListaPlanos(cfg.precosPlanos);
    const metodosAtivos = (cfg.metodosPagamento || []).filter(
      (m) => m.ativo !== false,
    );

    const usersComCodigo = await User.find(
      {
        codigoPromocionalLiberado: true,
        codigoPromocional: { $nin: [null, ""] },
      },
      { codigoPromocional: 1, _id: 0 },
    ).lean();

    const codigosDisponibilizadosAdmin = usersComCodigo
      .map((u) => String(u.codigoPromocional || "").trim())
      .filter(Boolean);

    const comprasPendentes = await Compra.find({
      utilizadorId: user._id,
      status: "pendente",
    }).sort({ criadoEm: -1 });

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
    if (!sessId) return res.redirect("/");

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
    } = req.body;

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
    if (!sessUser || !sessUser.id) return res.redirect("/");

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
    if (!sessUser || !sessUser.id) return res.redirect("/");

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
  logout,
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
