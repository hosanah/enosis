const express = require('express');
const { getAuthDb } = require('../config/authdb');
const { getWhatsAppSettings, saveWhatsAppSettings, normalizePhone, renderTemplate, buildVoucherText, sendEvolutionMessage, checkWhatsAppNumber, pickTemplateIndex, typingDelayMs, enqueueSend, messageIdFrom, findRecentSuccessfulSend, getManagedInstance, createManagedInstance, getManagedInstanceStatus, deleteManagedInstance, createWhatsAppSendLog, updateWhatsAppSendLog, listWhatsAppSendLogs } = require('../services/whatsapp');

const router = express.Router();
const events = ['natal', 'anonovo'];

function getValues(data = {}) {
  return {
    hospede: data.nome_hospede || '', mesa: data.nummesa || '', apartamento: data.coduh || '',
    quantidade: data.quantidade || '', reserva: data.numreserva || ''
  };
}

// Sorteia um dos templates do evento. A prévia devolve o índice sorteado e o
// envio usa o mesmo, para o hóspede receber exatamente o texto que o atendente viu.
async function createPreview(evento, data, phone, validatePhone = true, templateIndex) {
  if (!events.includes(evento)) throw new Error('Evento inválido.');
  const settings = await getWhatsAppSettings(getAuthDb());
  const templates = settings.templates[evento];
  const requested = Number.parseInt(templateIndex, 10);
  const index = Number.isInteger(requested) && requested >= 0 && requested < templates.length ? requested : pickTemplateIndex(templates);
  const telefone = validatePhone ? normalizePhone(phone) : String(phone || '').trim();
  const mensagem = renderTemplate(templates[index], getValues(data));
  const voucher = buildVoucherText({ ...data, evento });
  return { telefone, mensagem, voucher, templateIndex: index, totalTemplates: templates.length };
}

function readableSendError(error) {
  const message = String(error?.message || 'Falha ao enviar pela Evolution Go.').trim();
  if (/<!doctype|<html[\s>]/i.test(message)) {
    return 'A Evolution Go retornou uma página HTML em vez de uma resposta de API. Verifique o endereço configurado.';
  }
  if (error?.cause?.code) {
    return `Não foi possível conectar à Evolution Go (${error.cause.code}). Verifique o endereço e a conectividade.`;
  }
  return message.replace(/\s+/g, ' ').slice(0, 500);
}

// 401/403 da Evolution não é sessão expirada: repassar deslogava o atendente
const statusExterno = (error) => ([401, 403].includes(error.status) ? 502 : error.status || 502);

router.get('/logs', async (req, res) => {
  try {
    const result = await listWhatsAppSendLogs(getAuthDb(), req.query.page, req.query.limit);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Não foi possível carregar o histórico de envios.' });
  }
});

router.get('/config', async (req, res) => {
  try {
    const settings = await getWhatsAppSettings(getAuthDb());
    const instance = await getManagedInstance(getAuthDb());
    res.json({ data: { ...settings, evolutionConfigured: !!(process.env.EVOLUTION_API_URL && process.env.EVOLUTION_API_KEY), instanceExists: !!instance, instanceName: instance?.name || null, instanceStatus: instance?.status || 'not_created' } });
  } catch (error) { res.status(500).json({ error: 'Falha ao carregar configuração do WhatsApp.' }); }
});

router.post('/instance', async (req, res) => {
  try { res.status(201).json({ data: await createManagedInstance(getAuthDb()) }); }
  catch (error) { res.status(statusExterno(error)).json({ error: error.message || 'Falha ao criar instância WhatsApp.' }); }
});

router.get('/instance/status', async (req, res) => {
  try { res.json({ data: await getManagedInstanceStatus(getAuthDb()) }); }
  catch (error) { res.status(statusExterno(error)).json({ error: error.message || 'Falha ao consultar estado da instância.' }); }
});

router.delete('/instance', async (req, res) => {
  try { res.json(await deleteManagedInstance(getAuthDb())); }
  catch (error) { res.status(statusExterno(error)).json({ error: error.message || 'Falha ao apagar instância WhatsApp.' }); }
});

router.put('/config', async (req, res) => {
  try { res.json({ data: await saveWhatsAppSettings(getAuthDb(), req.body) }); }
  catch (error) { res.status(400).json({ error: error.message }); }
});

router.post('/preview', async (req, res) => {
  try { res.json({ data: await createPreview(req.body?.evento, req.body?.data, req.body?.telefone, false, req.body?.templateIndex) }); }
  catch (error) { res.status(400).json({ error: error.message }); }
});

router.post('/send', async (req, res) => {
  const db = getAuthDb();
  const payload = req.body || {};
  let sendLogId = null;
  try {
    sendLogId = await createWhatsAppSendLog(db, {
      evento: payload.evento,
      hospede: payload.data?.nome_hospede,
      telefone: payload.telefone,
      reserva: payload.data?.numreserva
    });
  } catch (error) {
    console.error('Falha ao iniciar log de envio WhatsApp:', error.message);
  }

  try {
    const preview = await createPreview(payload.evento, payload.data, payload.telefone, true, payload.templateIndex);
    const instance = await getManagedInstance(db);
    if (!instance || !instance.token) {
      const error = new Error('Crie e conecte a instância WhatsApp antes de enviar mensagens.');
      error.status = 409;
      throw error;
    }
    const recent = await findRecentSuccessfulSend(db, payload.evento, payload.data?.numreserva);
    if (recent && !payload.forcarReenvio) {
      const error = new Error('Esta confirmação já foi enviada com sucesso há poucos minutos. Aguarde antes de reenviar para não repetir a mensagem ao hóspede.');
      error.status = 409;
      throw error;
    }
    const evolution = { baseUrl: process.env.EVOLUTION_API_URL, apiKey: instance.token };
    // preview.telefone já vem normalizado (só dígitos, com DDI); o '+' evita que seja
    // normalizado de novo e ganhe um 55 extra (ex.: +1 com 11 dígitos virava 551...)
    const phone = `+${preview.telefone}`;
    // Uma mensagem só por hóspede (sem PDF): metade do volume e nenhum arquivo
    // vindo de número desconhecido.
    const textResult = await enqueueSend(async () => {
      const check = await checkWhatsAppNumber({ ...evolution, phone });
      if (!check.exists) {
        const error = new Error(`O número ${preview.telefone} não tem WhatsApp. Confira o telefone do hóspede; nada foi enviado.`);
        error.status = 422;
        throw error;
      }
      return sendEvolutionMessage({ ...evolution, phone, text: preview.mensagem, delay: typingDelayMs() });
    });
    const messageId = messageIdFrom(textResult);
    const successMessage = `Mensagem enviada com sucesso para ${preview.telefone} (template ${preview.templateIndex + 1} de ${preview.totalTemplates}).`;
    if (sendLogId) {
      try { await updateWhatsAppSendLog(db, sendLogId, 'success', successMessage, messageId); }
      catch (error) { console.error('Falha ao atualizar log de envio WhatsApp:', error.message); }
    }
    res.json({ ok: true, telefone: preview.telefone, messageId, templateIndex: preview.templateIndex, message: successMessage });
  } catch (error) {
    const errorDetail = readableSendError(error);
    const detail = errorDetail;
    if (sendLogId) {
      try { await updateWhatsAppSendLog(db, sendLogId, 'error', detail); }
      catch (logError) { console.error('Falha ao atualizar log de envio WhatsApp:', logError.message); }
    }
    res.status(statusExterno(error)).json({ error: detail, message: `Não foi possível enviar a mensagem: ${detail}` });
  }
});

module.exports = router;
