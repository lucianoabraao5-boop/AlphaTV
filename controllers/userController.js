async function mostrarSubscricao(req, res) {
  try {
    const sessId = req.session?.utilizador?.id;
    if (!sessId) return res.redirect("/");

    const user = await User.findById(sessId);
    if (!user) return res.redirect("/");

    const cfg = obterConfigGlobal(req);
    const planosAtualizados = obterListaPlanos(cfg.precosPlanos);
    const metodosAtivos = (cfg.metodosPagamento || []).filter((m) => m.ativo !== false);

    // Códigos promocionais efetivamente disponibilizados pelo Admin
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

    const historicoConfirmadoAdmin = (user.historicoCompras || []).filter(
      (c) => compraConfirmadaPeloAdmin(c),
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

    const metodoObj = (cfg.metodosPagamento || []).find((m) => m.id === metodoPagamento);
    const nomeMetodo = metodoObj ? metodoObj.nome : String(metodoPagamento || "Pagamento");
    const tipoMetodo = (metodoObj && metodoObj.tipo) || String(metodoPagamento || "").toLowerCase();
    const entidadeMetodo = (metodoObj && metodoObj.entidade) || cfg.entidade || "21478";
    const chavePixMetodo = (metodoObj && metodoObj.chavePix) || "";
    const mbwayMetodo = (metodoObj && metodoObj.numeroMbway) || "";
    const ibanMetodo = (metodoObj && metodoObj.iban) || "";

    if (tipoMetodo.includes("cartao")) {
      const numLimpo = String(cartaoNumero || "").replace(/\D/g, "");
      if (
        numLimpo.length < 12 ||
        !String(cartaoNome || "").trim() ||
        !String(cartaoValidade || "").trim() ||
        String(cartaoCvv || "").replace(/\D/g, "").length < 3
      ) {
        return res.redirect(
          "/subscricao?erro=" + encodeURIComponent("Preencha todos os dados do cartão (número, nome, validade e CVV)."),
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
          "/subscricao?erro=" + encodeURIComponent("Código promocional inválido ou não disponibilizado pelo admin."),
        );
      }
    }

    const valorFinal = Number(Math.max(0.5, plano.valorBase - desconto).toFixed(2));
    const moedaSel = String(moedaPreferida || "EUR").toUpperCase();
    const taxaNum = Number(taxaCambioOntem) > 0 ? Number(taxaCambioOntem) : 1;
    const valorConvertido = Number((valorFinal * taxaNum).toFixed(2));

    const codigoRecibo = gerarCodigoRecibo();
    const prefRef = (metodoObj && metodoObj.referencia) || cfg.referenciaBase || "900";
    const referenciaPagamento = gerarReferenciaPagamento(tipoMetodo, prefRef);
    const cartaoFinal4 = String(cartaoNumero || "").replace(/\D/g, "").slice(-4);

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
        ? `${String(cartaoNome || "").trim()} •••• ${cartaoFinal4} (${String(cartaoValidade || "").trim()})`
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

    const codigo = decodeURIComponent(String(req.params.codigoRecibo || "")).trim();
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