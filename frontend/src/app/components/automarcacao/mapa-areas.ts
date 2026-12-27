/**
 * Geometria do mapa da automarcação: áreas (praças) do mapa impresso,
 * posição das mesas e enquadramento da tela.
 */
export interface Quadro { x: number; y: number; w: number; h: number; }

export interface PosicaoMesa { numero: number; x: number; y: number; }

export interface LayoutMapa { largura: number; altura: number; imagem: string; mesas: PosicaoMesa[]; }

export interface MesaPosicionada extends PosicaoMesa { raio: number; }

export interface AreaMapa extends Quadro {
  nome: string;
  curto: string;
  de: number;
  ate: number;
  estreita: boolean;
  mesas: MesaPosicionada[];
}

const AREAS: [nome: string, curto: string, de: number, ate: number][] = [
  ['Praças 1 e 2', '1 e 2', 1, 68],
  ['Praças 3 e 4', '3 e 4', 69, 107],
  ['Praças 5 e 6', '5 e 6', 108, 137],
  ['Lounge', 'Lounge', 138, 239],
  ['Praça 7', 'Praça 7', 240, 272],
  ['Explanada', 'Explanada', 273, 321],
  ['Praça 8', 'Praça 8', 322, 355],
  ['Praça 9', 'Praça 9', 356, 389]
];
const MARGEM = 17;

const SPLASH = 'Entrada pelo Splash';
const ONDAS = 'Entrada pela Piscina de Ondas';
const ENTRADA_A = 'Entrada A (pelo Splash)';
const ENTRADAS_B_C = 'Entradas B e C (Piscina de Ondas)';
const ENTRADA_D = 'Entrada D (Arena)';

/**
 * Entrada de cada área, usada no voucher do autoatendimento e no impresso do Ano Novo.
 */
const ACESSOS: Record<string, Record<string, string>> = {
  anonovo: {
    'Praças 1 e 2': ENTRADA_A,
    'Praças 3 e 4': ENTRADA_A,
    'Praças 5 e 6': ENTRADA_A,
    'Lounge': ENTRADAS_B_C,
    'Praça 7': ENTRADA_D,
    'Explanada': ENTRADA_D,
    'Praça 8': ENTRADA_D,
    'Praça 9': ENTRADA_D
  },
  natal: {
    'Praças 1 e 2': SPLASH,
    'Praças 3 e 4': SPLASH,
    'Praças 5 e 6': SPLASH,
    'Lounge': ONDAS,
    'Praça 7': ONDAS,
    'Explanada': ONDAS,
    'Praça 8': SPLASH,
    'Praça 9': SPLASH
  }
};

/** Área da mesa no mapa atual, com a faixa de números; undefined se o número não está no mapa. */
export function areaPorMesa(numero: number): { nome: string; de: number; ate: number } | undefined {
  const area = AREAS.find(([, , de, ate]) => numero >= de && numero <= ate);
  return area && { nome: area[0], de: area[2], ate: area[3] };
}

/** Nome da área da mesa; vazio se o número não está no mapa. */
export function nomeDaArea(numero: number): string {
  return areaPorMesa(numero)?.nome ?? '';
}

/** Instrução de acesso da mesa no evento; vazio se o número não está no mapa. */
export function acessoDaMesa(evento: string, numero: number): string {
  return ACESSOS[evento]?.[nomeDaArea(numero)] ?? '';
}

export function montarAreas(posicoes: PosicaoMesa[]): AreaMapa[] {
  return AREAS.map(([nome, curto, de, ate]) => {
    const pos = posicoes.filter((m) => m.numero >= de && m.numero <= ate);
    const mesas = pos.map((m) => {
      const vizinha = Math.min(...pos.filter((o) => o !== m).map((o) => Math.hypot(o.x - m.x, o.y - m.y)));
      return { ...m, raio: Math.min(11, vizinha * 0.46) };
    });
    const xs = pos.map((m) => m.x);
    const ys = pos.map((m) => m.y);
    const x = Math.min(...xs) - MARGEM;
    const y = Math.min(...ys) - MARGEM;
    const w = Math.max(...xs) + MARGEM - x;
    return { nome, curto, de, ate, mesas, x, y, w, h: Math.max(...ys) + MARGEM - y, estreita: w < 130 };
  });
}

/** Menor quadro com a proporção da tela que mostra a área inteira. */
export function enquadrar(area: Quadro, proporcao: number): Quadro {
  const w = Math.max(area.w, area.h / proporcao);
  const h = w * proporcao;
  return { x: area.x + area.w / 2 - w / 2, y: area.y + area.h / 2 - h / 2, w, h };
}

/** Quadro intermediário de uma animação de zoom (t de 0 a 1). */
export function interpolar(a: Quadro, b: Quadro, t: number): Quadro {
  const w = a.w * Math.pow(b.w / a.w, t);
  const h = a.h * Math.pow(b.h / a.h, t);
  const k = Math.abs(a.w - b.w) < 1e-6 ? t : (a.w - w) / (a.w - b.w);
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, w, h };
}

/** Mantém o quadro dentro da área, com uma pequena folga. */
export function limitar(v: Quadro, area: Quadro): Quadro {
  const fx = v.w * 0.1;
  const fy = v.h * 0.1;
  return {
    ...v,
    x: Math.min(Math.max(v.x, area.x - fx), area.x + area.w - v.w + fx),
    y: Math.min(Math.max(v.y, area.y - fy), area.y + area.h - v.h + fy)
  };
}
