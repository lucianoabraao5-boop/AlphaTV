const express = require("express");
const router = express.Router();
const userController = require("../controllers/userController");

function garantirHandler(fn, nome) {
  if (typeof fn === "function") return fn;
  return (req, res) => {
    console.error(`Handler em falta em userController: ${nome}`);
    if (req.accepts("json") && !req.accepts("html")) {
      return res.status(500).json({
        ok: false,
        message: `Rota temporariamente indisponível (${nome}).`,
      });
    }
    return res.status(500).send(`Rota temporariamente indisponível (${nome}).`);
  };
}

// Login / Registo / Logout
router.get("/", garantirHandler(userController.mostrarLogin, "mostrarLogin"));
router.get(
  "/login",
  garantirHandler(userController.mostrarLogin, "mostrarLogin"),
);
router.post(
  "/login",
  garantirHandler(userController.processarLogin, "processarLogin"),
);

router.get(
  "/cadastro",
  garantirHandler(userController.mostrarCadastro, "mostrarCadastro"),
);
router.post(
  "/cadastro",
  garantirHandler(userController.processarCadastro, "processarCadastro"),
);

router.get(
  "/cadastrar",
  garantirHandler(userController.mostrarCadastro, "mostrarCadastro"),
);
router.post(
  "/cadastrar",
  garantirHandler(userController.processarCadastro, "processarCadastro"),
);

router.get("/logout", garantirHandler(userController.logout, "logout"));
router.post("/logout", garantirHandler(userController.logout, "logout"));

// Recuperação de senha e conta (GET + POST)
router.get(
  "/recuperar-senha",
  garantirHandler(
    userController.mostrarRecuperarSenha,
    "mostrarRecuperarSenha",
  ),
);
router.post(
  "/recuperar-senha",
  garantirHandler(
    userController.processarRecuperarSenha,
    "processarRecuperarSenha",
  ),
);
router.get(
  "/recuperar-conta",
  garantirHandler(
    userController.mostrarRecuperarSenha,
    "mostrarRecuperarSenha",
  ),
);
router.post(
  "/recuperar-conta",
  garantirHandler(userController.recuperarConta, "recuperarConta"),
);
router.post(
  "/redefinir-senha",
  garantirHandler(userController.redefinirSenha, "redefinirSenha"),
);

// PIN / Código promocional
router.post(
  "/pin/definir",
  garantirHandler(userController.definirPin, "definirPin"),
);
router.post(
  "/pin/verificar",
  garantirHandler(userController.verificarPin, "verificarPin"),
);
router.post(
  "/codigo-promocional",
  garantirHandler(
    userController.aplicarCodigoPromocional,
    "aplicarCodigoPromocional",
  ),
);

// Gestão de Utilizadores e Código Convite (Admin)
router.post(
  "/admin/utilizador/:id/apagar",
  garantirHandler(userController.apagarUtilizador, "apagarUtilizador"),
);
router.post(
  "/admin/utilizador/:id/codigo-promocional",
  garantirHandler(
    userController.disponibilizarCodigoUtilizador,
    "disponibilizarCodigoUtilizador",
  ),
);
router.post(
  "/admin/utilizador/:id/codigo/disponibilizar",
  garantirHandler(
    userController.disponibilizarCodigoUtilizador,
    "disponibilizarCodigoUtilizador",
  ),
);
router.post(
  "/admin/utilizador/:id/codigo/remover",
  garantirHandler(
    userController.removerCodigoUtilizador,
    "removerCodigoUtilizador",
  ),
);

// Chat Individual (1-para-1)
router.get(
  "/chat/mensagens",
  garantirHandler(userController.obterMensagensChat, "obterMensagensChat"),
);
router.post(
  "/chat/enviar",
  garantirHandler(userController.enviarMensagemChat, "enviarMensagemChat"),
);

// Player e Subscrição / Pagamentos
router.get(
  "/player",
  garantirHandler(userController.mostrarPlayer, "mostrarPlayer"),
);
router.get(
  "/subscricao",
  garantirHandler(userController.mostrarSubscricao, "mostrarSubscricao"),
);
router.post(
  "/subscricao/iniciar",
  garantirHandler(userController.iniciarPagamento, "iniciarPagamento"),
);
router.post(
  "/pagamento/confirmar/:codigoRecibo",
  garantirHandler(userController.confirmarPagamento, "confirmarPagamento"),
);
router.get(
  "/recibo/:codigoRecibo",
  garantirHandler(userController.verRecibo, "verRecibo"),
);

module.exports = router;
