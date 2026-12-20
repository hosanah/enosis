/**
 * Mapa público de mesas (sem login).
 * Mostra o mapa do evento com as mesas marcadas (vermelho) e parcialmente marcadas (azul).
 * As posições das mesas vêm de /mapa/mesas.json (extraídas do PDF do mapa)
 * e a ocupação vem da rota pública da API, atualizada a cada 5 segundos.
 */
import { Component, ElementRef, OnDestroy, OnInit, ViewChild, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { HttpBackend, HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';

type StatusMesa = 'livre' | 'parcial' | 'marcada';

interface PosicaoMesa {
  numero: number;
  x: number;
  y: number;
}

interface LayoutMapa {
  largura: number;
  altura: number;
  imagem: string;
  mesas: PosicaoMesa[];
}

interface OcupacaoMesa {
  nummesa: number;
  ocupados: number;
  quantidadetotal: number;
  status: StatusMesa;
}

interface MesaNoMapa extends PosicaoMesa {
  rotulo: string;
  status: StatusMesa;
  ocupados: number;
  total: number;
}

const INTERVALO_ATUALIZACAO_MS = 5000;

const NOMES_EVENTO: Record<string, string> = { natal: 'Natal', anonovo: 'Ano Novo' };
const ZOOM_MIN = 1;
const ZOOM_MAX = 8;

@Component({
  selector: 'app-mapa-mesas',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './mapa-mesas.html',
  styleUrl: './mapa-mesas.scss'
})
export class MapaMesasComponent implements OnInit, OnDestroy {
  // HttpBackend ignora os interceptors (login, loading global e toasts de erro).
  private readonly http = new HttpClient(inject(HttpBackend));
  private readonly route = inject(ActivatedRoute);

  @ViewChild('svgEl', { static: true }) svgEl!: ElementRef<SVGSVGElement>;

  readonly evento = signal<string>('anonovo');
  readonly nomeEvento = computed(() => NOMES_EVENTO[this.evento()] ?? this.evento());
  readonly layout = signal<LayoutMapa | null>(null);
  readonly ocupacao = signal<Map<number, OcupacaoMesa>>(new Map());
  readonly atualizadoEm = signal<Date | null>(null);
  readonly erro = signal<string | null>(null);
  readonly selecionada = signal<number | null>(null);
  readonly viewBox = signal({ x: 0, y: 0, w: 1, h: 1 });
  busca = '';

  readonly mesas = computed<MesaNoMapa[]>(() => {
    const layout = this.layout();
    if (!layout) return [];
    const ocup = this.ocupacao();
    return layout.mesas.map((m) => {
      const o = ocup.get(m.numero);
      return {
        ...m,
        rotulo: String(m.numero).padStart(2, '0'),
        status: o ? this.calcularStatus(o.ocupados, o.quantidadetotal) : 'livre',
        ocupados: o?.ocupados ?? 0,
        total: o?.quantidadetotal ?? 0
      };
    });
  });

  readonly mesasComMarcacao = computed(() => this.mesas().filter((m) => m.status !== 'livre'));
  readonly totalMarcadas = computed(() => this.mesas().filter((m) => m.status === 'marcada').length);
  readonly totalParciais = computed(() => this.mesas().filter((m) => m.status === 'parcial').length);
  readonly totalLivres = computed(() => this.mesas().filter((m) => m.status === 'livre').length);
  readonly mesaSelecionada = computed(() => this.mesas().find((m) => m.numero === this.selecionada()) ?? null);
  readonly viewBoxAttr = computed(() => {
    const v = this.viewBox();
    return `${v.x} ${v.y} ${v.w} ${v.h}`;
  });

  private timer: ReturnType<typeof setInterval> | null = null;
  private carregando = false;
  private ponteiros = new Map<number, { x: number; y: number }>();
  private distanciaPinca = 0;
  private arrastou = false;

  ngOnInit(): void {
    const evento = this.route.snapshot.data['evento'] ?? this.route.snapshot.paramMap.get('evento');
    if (evento) this.evento.set(evento);

    this.http.get<LayoutMapa>('mapa/mesas.json').subscribe({
      next: (layout) => {
        this.layout.set(layout);
        this.resetarZoom();
      },
      error: () => this.erro.set('Não foi possível carregar o mapa.')
    });

    this.carregarOcupacao();
    this.timer = setInterval(() => this.carregarOcupacao(), INTERVALO_ATUALIZACAO_MS);
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  carregarOcupacao(): void {
    // Aba em segundo plano não consulta; volta a atualizar quando a pessoa reabre
    if (this.carregando || document.hidden) return;
    this.carregando = true;
    this.http
      .get<{ data: OcupacaoMesa[]; atualizadoEm: string }>(
        `${environment.apiUrl}/publico/mapa-mesas/${this.evento()}`
      )
      .subscribe({
        next: (resp) => {
          const mapa = new Map<number, OcupacaoMesa>();
          for (const m of resp.data || []) mapa.set(Number(m.nummesa), m);
          this.ocupacao.set(mapa);
          this.atualizadoEm.set(new Date(resp.atualizadoEm || Date.now()));
          this.erro.set(null);
          this.carregando = false;
        },
        error: () => {
          this.erro.set('Não foi possível atualizar a ocupação das mesas. Tentando de novo em instantes.');
          this.carregando = false;
        }
      });
  }

  selecionar(numero: number, ev?: Event): void {
    ev?.stopPropagation();
    if (this.arrastou) return;
    this.selecionada.set(this.selecionada() === numero ? null : numero);
  }

  buscarMesa(): void {
    const numero = Number(String(this.busca).trim());
    const mesa = this.mesas().find((m) => m.numero === numero);
    if (!mesa) {
      this.selecionada.set(null);
      return;
    }
    this.selecionada.set(numero);
    const layout = this.layout()!;
    const w = layout.largura / 4;
    const h = layout.altura / 4;
    this.viewBox.set(this.limitar({ x: mesa.x - w / 2, y: mesa.y - h / 2, w, h }));
  }

  // ---- zoom e arraste ----
  resetarZoom(): void {
    const layout = this.layout();
    if (layout) this.viewBox.set({ x: 0, y: 0, w: layout.largura, h: layout.altura });
  }

  zoom(fator: number, cx?: number, cy?: number): void {
    const layout = this.layout();
    if (!layout) return;
    const v = this.viewBox();
    const escalaAtual = layout.largura / v.w;
    const novaEscala = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, escalaAtual * fator));
    const w = layout.largura / novaEscala;
    const h = layout.altura / novaEscala;
    const px = cx ?? v.x + v.w / 2;
    const py = cy ?? v.y + v.h / 2;
    const rx = (px - v.x) / v.w;
    const ry = (py - v.y) / v.h;
    this.viewBox.set(this.limitar({ x: px - rx * w, y: py - ry * h, w, h }));
  }

  onWheel(ev: WheelEvent): void {
    ev.preventDefault();
    const p = this.pontoNoSvg(ev.clientX, ev.clientY);
    this.zoom(ev.deltaY < 0 ? 1.2 : 1 / 1.2, p.x, p.y);
  }

  onPointerDown(ev: PointerEvent): void {
    this.svgEl.nativeElement.setPointerCapture?.(ev.pointerId);
    this.ponteiros.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    this.arrastou = false;
    if (this.ponteiros.size === 2) this.distanciaPinca = this.distanciaEntrePonteiros();
  }

  onPointerMove(ev: PointerEvent): void {
    const anterior = this.ponteiros.get(ev.pointerId);
    if (!anterior) return;
    const atual = { x: ev.clientX, y: ev.clientY };
    this.ponteiros.set(ev.pointerId, atual);

    if (this.ponteiros.size === 2) {
      const dist = this.distanciaEntrePonteiros();
      if (this.distanciaPinca > 0) {
        const pts = [...this.ponteiros.values()];
        const centro = this.pontoNoSvg((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
        this.zoom(dist / this.distanciaPinca, centro.x, centro.y);
      }
      this.distanciaPinca = dist;
      this.arrastou = true;
      return;
    }

    const dxTela = atual.x - anterior.x;
    const dyTela = atual.y - anterior.y;
    if (Math.abs(dxTela) + Math.abs(dyTela) > 2) this.arrastou = true;
    const rect = this.svgEl.nativeElement.getBoundingClientRect();
    const v = this.viewBox();
    const escala = Math.max(v.w / rect.width, v.h / rect.height);
    this.viewBox.set(this.limitar({ ...v, x: v.x - dxTela * escala, y: v.y - dyTela * escala }));
  }

  onPointerUp(ev: PointerEvent): void {
    this.ponteiros.delete(ev.pointerId);
    if (this.ponteiros.size < 2) this.distanciaPinca = 0;
    // deixa o clique (que vem logo depois) saber se houve arraste
    setTimeout(() => (this.arrastou = false));
  }

  fecharDetalhe(): void {
    if (!this.arrastou) this.selecionada.set(null);
  }

  private calcularStatus(ocupados: number, total: number): StatusMesa {
    const o = Number(ocupados) || 0;
    const t = Number(total) || 0;
    if (o <= 0) return 'livre';
    return t > 0 && o < t ? 'parcial' : 'marcada';
  }

  trackMesa = (_: number, m: MesaNoMapa) => m.numero;

  private distanciaEntrePonteiros(): number {
    const [a, b] = [...this.ponteiros.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  private pontoNoSvg(clientX: number, clientY: number): { x: number; y: number } {
    const svg = this.svgEl.nativeElement;
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }

  private limitar(v: { x: number; y: number; w: number; h: number }) {
    const layout = this.layout();
    if (!layout) return v;
    const x = Math.min(Math.max(v.x, 0), Math.max(0, layout.largura - v.w));
    const y = Math.min(Math.max(v.y, 0), Math.max(0, layout.altura - v.h));
    return { ...v, x, y };
  }
}
