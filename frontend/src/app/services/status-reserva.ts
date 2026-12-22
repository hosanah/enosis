/** Nomes dos status de reserva do CM (RESERVASFRONT.STATUSRESERVA) */
const STATUS_RESERVA: Record<number, string> = {
  1: 'Confirmada',
  2: 'Check-in'
};

/** Nome do status; se for desconhecido, mostra o próprio código */
export function nomeStatusReserva(status: number | null | undefined): string {
  if (status === null || status === undefined) return '-';
  return STATUS_RESERVA[status] ?? String(status);
}
