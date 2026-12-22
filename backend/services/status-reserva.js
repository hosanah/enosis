const { getAuthDb } = require('../config/authdb');

const DIRETRIZ_STATUS_1 = 'INCLUIR_RESERVAS_STATUS_1';

// Filtro de status das reservas do CM (alias RV) usado no Natal e no Ano Novo.
// Diretriz habilitada: status 1 e 2. Desabilitada: somente status 2.
async function filtroStatusReserva() {
  let incluirStatus1 = true;
  try {
    const { rows } = await getAuthDb().query(
      'SELECT habilitado FROM diretrizes WHERE code = ?',
      [DIRETRIZ_STATUS_1]
    );
    if (rows.length > 0) incluirStatus1 = !!rows[0].habilitado;
  } catch (e) {
    // em caso de falha na leitura da diretriz, mantém o comportamento padrão (incluir)
    console.error(`Erro ao consultar diretriz ${DIRETRIZ_STATUS_1}:`, e);
  }
  return incluirStatus1 ? 'RV.STATUSRESERVA IN (1,2)' : 'RV.STATUSRESERVA = 2';
}

module.exports = { filtroStatusReserva };
