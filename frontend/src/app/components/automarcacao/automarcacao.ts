/**
 * Automarcação de mesa pelo hóspede (sem login).
 * Fluxo: identificação, diretrizes, quantidade, área do mapa, mesa, conferência e voucher.
 */
import { ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { HttpBackend, HttpClient, HttpErrorResponse } from '@angular/common/http';
import { AutomarcacaoService, Identificacao, MarcacaoFeita, MesaLugares, SituacaoAutomarcacao } from '../../services/automarcacao.service';
import { imagemVoucher, salvarImagem } from './voucher-imagem';
import { AreaMapa, LayoutMapa, MesaPosicionada, Quadro, enquadrar, interpolar, limitar, montarAreas } from './mapa-areas';

type Etapa = 'inicio' | 'identificacao' | 'diretrizes' | 'quantidade' | 'mapa' | 'revisao' | 'voucher';

interface MesaTela extends MesaPosicionada {
  id: number;
  total: number;
  livres: number;
  cabe: boolean;
  cadeiras: { x: number; y: number; estado: EstadoCadeira }[];
}

type EstadoCadeira = 'livre' | 'ocupada' | 'grupo' | 'fora';

const ATUALIZAR_MS = 10000;
const ZOOM_MAX = 7;
const NOMES: Record<string, string> = { natal: 'Natal', anonovo: 'Ano Novo' };

@Component({
  selector: 'app-automarcacao',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './automarcacao.html',
  styleUrl: './automarcacao.scss'
})
export class AutomarcacaoComponent implements OnInit, OnDestroy {
  private readonly api = inject(AutomarcacaoService);
  private readonly http = new HttpClient(inject(HttpBackend));
  private readonly route = inject(ActivatedRoute);
  private readonly conteudo = viewChild<ElementRef<HTMLElement>>('conteudo');
  private readonly svg = viewChild<ElementRef<SVGSVGElement>>('svg');
  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('video');
  private readonly telas = inject(ChangeDetectorRef);

  readonly evento: string = this.route.snapshot.data['evento'];
  readonly nomeEvento = NOMES[this.evento];

  readonly etapa = signal<Etapa>('inicio');
  readonly info = signal<SituacaoAutomarcacao | null>(null);
  readonly erro = signal('');
  readonly ocupado = signal(false);
  readonly ajudaAberta = signal(false);
  readonly videoAberto = signal(false);

  // Identificação
  modo: 'reserva' | 'apartamento' = 'reserva';
  numreserva = '';
  apartamento = '';
  readonly sessao = signal<Identificacao | null>(null);
  readonly aceite = signal(false);
  readonly quantidade = signal(1);

  // Mapa
  readonly layout = signal<LayoutMapa | null>(null);
  readonly areas = computed(() => montarAreas(this.layout()?.mesas ?? []));
  readonly lugares = signal<Map<number, MesaLugares> | null>(null);
  readonly area = signal<AreaMapa | null>(null);
  readonly progresso = signal(0); // 0 = mapa geral, 1 = área aberta
  readonly quadro = signal<Quadro>({ x: 0, y: 0, w: 1, h: 1 });
  readonly alturaMapa = signal(0);
  readonly numeroTocado = signal<number | null>(null);
  readonly aviso = signal('');
  readonly voucher = signal<MarcacaoFeita[]>([]);

  readonly dataEvento = computed(() => {
    const d = this.info()?.dataEvento;
    return d ? new Date(`${d}T12:00:00`).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' }) : '';
  });
  readonly viewBox = computed(() => {
    const q = this.quadro();
    return `${q.x} ${q.y} ${q.w} ${q.h}`;
  });
  readonly resumoAreas = computed(() =>
    this.areas().map((area) => ({ area, disponiveis: area.mesas.filter((m) => this.livres(m.numero) >= this.quantidade()).length }))
  );
  readonly grupoNaoCabe = computed(() => !!this.lugares() && !!this.layout() && this.resumoAreas().every((r) => !r.disponiveis));
  readonly mesasDaArea = computed<MesaTela[]>(() => (this.area()?.mesas ?? []).map((m) => this.montarMesa(m)));
  readonly mesaTocada = computed(() => this.mesasDaArea().find((m) => m.numero === this.numeroTocado()) ?? null);
  readonly mensagemAjuda = computed(() => {
    const s = this.sessao();
    const quem = s ? `Minha reserva é a ${s.reserva.numreserva}, apartamento ${s.reserva.coduh}. ` : '';
    const pedido = s && this.etapa() === 'mapa' && this.grupoNaoCabe()
      ? `Somos ${this.quantidade()} pessoas e queremos marcar mesa para o ${this.nomeEvento}.`
      : `Preciso de ajuda com a mesa do ${this.nomeEvento}.`;
    return `Olá! ${quem}${pedido}`;
  });
  readonly linkAjuda = computed(() => {
    const numero = this.info()?.whatsapp;
    return numero ? `https://wa.me/${numero}?text=${encodeURIComponent(this.mensagemAjuda())}` : '';
  });

  private timer: ReturnType<typeof setInterval> | null = null;
  private animacao = 0;
  private readonly semMovimento = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly ponteiros = new Map<number, { x: number; y: number }>();
  private percurso = 0;
  private pinca = 0;
  private alvo: number | null = null;

  ngOnInit(): void {
    this.carregarSituacao();
  }

  ngOnDestroy(): void {
    this.pararAtualizacao();
    cancelAnimationFrame(this.animacao);
  }

  carregarSituacao(): void {
    this.erro.set('');
    this.api.situacao(this.evento).subscribe({
      next: (info) => {
        this.info.set(info);
        if (info.situacao === 'aberta') this.etapa.set('identificacao');
      },
      error: (e) => this.erro.set(this.mensagemErro(e))
    });
  }

  // ---- identificação ----
  trocarModo(modo: 'reserva' | 'apartamento'): void {
    this.modo = modo;
    this.erro.set('');
  }

  /** Toca com som: o celular só permite se o play sair do próprio toque no botão. */
  abrirVideo(): void {
    this.videoAberto.set(true);
    this.telas.detectChanges();
    this.video()?.nativeElement.play().catch(() => undefined); // sem permissão, ficam os controles do vídeo
  }

  identificar(): void {
    if (this.ocupado()) return;
    const porReserva = this.modo === 'reserva';
    if (porReserva ? !this.numreserva.trim() : !this.apartamento.trim()) {
      this.erro.set(porReserva ? 'Digite o número da reserva.' : 'Digite o apartamento.');
      return;
    }
    this.erro.set('');
    this.ocupado.set(true);
    const dados = porReserva ? { numreserva: this.numreserva.trim() } : { apartamento: this.apartamento.trim() };
    this.api.identificar(this.evento, dados).subscribe({
      next: (s) => {
        this.ocupado.set(false);
        this.sessao.set(s);
        this.quantidade.set(s.reserva.totalHospedes);
        this.aceite.set(false);
        if (s.marcacoes.length) {
          this.voucher.set(s.marcacoes);
          this.ir('voucher');
        } else {
          this.ir('diretrizes');
        }
      },
      error: (e) => {
        this.ocupado.set(false);
        this.erro.set(this.mensagemErro(e));
      }
    });
  }

  mudarQuantidade(delta: number): void {
    const max = this.sessao()?.reserva.totalHospedes ?? 1;
    this.quantidade.update((q) => Math.min(max, Math.max(1, q + delta)));
  }

  ir(etapa: Etapa): void {
    this.erro.set('');
    this.aviso.set('');
    this.etapa.set(etapa);
    if (etapa !== 'mapa') this.pararAtualizacao();
    this.conteudo()?.nativeElement.scrollTo(0, 0);
  }

  voltar(): void {
    switch (this.etapa()) {
      case 'diretrizes': return this.reiniciar();
      case 'quantidade': return this.ir('diretrizes');
      case 'mapa': return this.area() ? this.fecharArea() : this.ir('quantidade');
      case 'revisao': return this.ir('mapa'), this.retomarMapa();
    }
  }

  get podeVoltar(): boolean {
    return ['diretrizes', 'quantidade', 'mapa', 'revisao'].includes(this.etapa()) && !this.ocupado();
  }

  async baixarVoucher(v: MarcacaoFeita): Promise<void> {
    const r = this.sessao()!.reserva;
    const area = this.areaDaMesa(v.nummesa);
    this.erro.set('');
    try {
      const imagem = await imagemVoucher(v.nummesa, [
        ['Evento', `${this.nomeEvento}, ${this.dataEvento()}`],
        ...(area ? [['Área', area] as [string, string]] : []),
        ['Pessoas', String(v.quantidade)],
        ['Reserva', String(r.numreserva)],
        ['Apartamento', r.coduh || 'A definir'],
        ['Hóspede', r.nome]
      ]);
      await salvarImagem(imagem, `voucher-mesa-${v.nummesa}.png`);
    } catch {
      this.erro.set('Não foi possível baixar. Tire um print desta tela.');
    }
  }

  reiniciar(): void {
    this.sessao.set(null);
    this.area.set(null);
    this.numeroTocado.set(null);
    this.ir('identificacao');
  }

  // ---- mapa ----
  abrirMapa(): void {
    this.area.set(null);
    this.progresso.set(0);
    this.numeroTocado.set(null);
    this.ir('mapa');
    if (!this.layout()) {
      this.http.get<LayoutMapa>('mapa/mesas.json').subscribe({
        next: (l) => {
          this.layout.set(l);
          this.mostrarMapaGeral();
        },
        error: () => this.aviso.set('Não foi possível carregar o mapa. Verifique a conexão e volte uma etapa.')
      });
    } else {
      this.mostrarMapaGeral();
    }
    this.iniciarAtualizacao();
  }

  private retomarMapa(): void {
    this.iniciarAtualizacao();
    this.numeroTocado.set(null);
  }

  private iniciarAtualizacao(): void {
    this.pararAtualizacao();
    this.carregarLugares();
    this.timer = setInterval(() => { if (!document.hidden) this.carregarLugares(); }, ATUALIZAR_MS);
  }

  private pararAtualizacao(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private carregarLugares(): void {
    this.api.mesas(this.evento).subscribe({
      next: (lista) => {
        this.lugares.set(new Map(lista.map((m) => [m.nummesa, m])));
        if (this.etapa() === 'mapa' && this.aviso().startsWith('Não foi possível atualizar')) this.aviso.set('');
      },
      error: (e: HttpErrorResponse) => {
        if (e.status === 403) this.carregarSituacaoFechada();
        else this.aviso.set('Não foi possível atualizar os lugares. Tentando de novo em instantes.');
      }
    });
  }

  private carregarSituacaoFechada(): void {
    this.pararAtualizacao();
    this.api.situacao(this.evento).subscribe((info) => {
      this.info.set(info);
      if (info.situacao !== 'aberta') this.ir('inicio');
    });
  }

  private livres(numero: number): number {
    return this.lugares()?.get(numero)?.livres ?? 0;
  }

  private montarMesa(m: MesaPosicionada): MesaTela {
    const l = this.lugares()?.get(m.numero);
    const total = l?.total ?? 0;
    const livres = l?.livres ?? 0;
    const cabe = livres >= this.quantidade();
    const ocupadas = total - livres;
    const doGrupo = cabe && this.numeroTocado() === m.numero ? this.quantidade() : 0;
    const cadeiras = Array.from({ length: total }, (_, i) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / total;
      const estado: EstadoCadeira = i < ocupadas ? 'ocupada' : i < ocupadas + doGrupo ? 'grupo' : cabe ? 'livre' : 'fora';
      return { x: m.x + m.raio * 0.79 * Math.cos(a), y: m.y + m.raio * 0.79 * Math.sin(a), estado };
    });
    return { ...m, id: l?.id ?? 0, total, livres, cabe, cadeiras };
  }

  private larguraTela(): number {
    return this.conteudo()?.nativeElement.clientWidth || 390;
  }

  private alturaArea(): number {
    return Math.max(260, (this.conteudo()?.nativeElement.clientHeight || 600) - 84);
  }

  private mostrarMapaGeral(): void {
    const l = this.layout()!;
    this.quadro.set({ x: 0, y: 0, w: l.largura, h: l.altura });
    this.alturaMapa.set((this.larguraTela() * l.altura) / l.largura);
  }

  private quadroDaArea(area: AreaMapa): Quadro {
    return enquadrar(area, this.alturaArea() / this.larguraTela());
  }

  abrirArea(area: AreaMapa, disponiveis: number): void {
    if (this.area() || !disponiveis) return;
    this.area.set(area);
    this.numeroTocado.set(null);
    this.conteudo()?.nativeElement.scrollTo(0, 0);
    const de = this.quadro();
    const para = this.quadroDaArea(area);
    const h0 = this.alturaMapa();
    const h1 = this.alturaArea();
    this.animar(900, (t) => {
      this.progresso.set(t);
      this.alturaMapa.set(h0 + (h1 - h0) * t);
      this.quadro.set(interpolar(de, para, t));
    });
  }

  fecharArea(): void {
    cancelAnimationFrame(this.animacao);
    this.area.set(null);
    this.numeroTocado.set(null);
    this.aviso.set('');
    this.progresso.set(0);
    this.mostrarMapaGeral();
  }

  private animar(ms: number, passo: (t: number) => void): void {
    cancelAnimationFrame(this.animacao);
    if (this.semMovimento) return passo(1);
    const inicio = performance.now();
    const quadro = () => {
      const t = Math.min(1, (performance.now() - inicio) / ms);
      passo(t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
      if (t < 1) this.animacao = requestAnimationFrame(quadro);
    };
    quadro();
  }

  zoomBotao(fator: number): void {
    const v = this.quadro();
    const para = this.comZoom(fator, v.x + v.w / 2, v.y + v.h / 2);
    this.animar(300, (t) => this.quadro.set(interpolar(v, para, t)));
  }

  private comZoom(fator: number, cx: number, cy: number): Quadro {
    const v = this.quadro();
    const inteiro = this.quadroDaArea(this.area()!);
    const w = Math.min(inteiro.w, Math.max(inteiro.w / ZOOM_MAX, v.w / fator));
    const k = w / v.w;
    return limitar({ x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k, w, h: v.h * k }, inteiro);
  }

  private pontoNoMapa(x: number, y: number): { x: number; y: number } {
    const r = this.svg()!.nativeElement.getBoundingClientRect();
    const v = this.quadro();
    return { x: v.x + ((x - r.left) * v.w) / r.width, y: v.y + ((y - r.top) * v.h) / r.height };
  }

  onWheel(ev: WheelEvent): void {
    if (!this.area() || this.progresso() < 1) return;
    ev.preventDefault();
    const p = this.pontoNoMapa(ev.clientX, ev.clientY);
    this.quadro.set(this.comZoom(ev.deltaY < 0 ? 1.15 : 1 / 1.15, p.x, p.y));
  }

  onPointerDown(ev: PointerEvent): void {
    if (!this.area() || this.progresso() < 1) return;
    cancelAnimationFrame(this.animacao);
    this.ponteiros.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.ponteiros.size === 1) {
      this.percurso = 0;
      const el = (ev.target as Element).closest('[data-mesa]');
      this.alvo = el ? Number(el.getAttribute('data-mesa')) : null;
    }
    this.pinca = 0;
    this.svg()!.nativeElement.setPointerCapture(ev.pointerId);
  }

  onPointerMove(ev: PointerEvent): void {
    const antes = this.ponteiros.get(ev.pointerId);
    if (!antes) return;
    this.ponteiros.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.ponteiros.size === 2) {
      this.percurso = Infinity;
      const [a, b] = [...this.ponteiros.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const c = this.pontoNoMapa((a.x + b.x) / 2, (a.y + b.y) / 2);
      if (this.pinca) this.quadro.set(this.comZoom(d / this.pinca, c.x, c.y));
      this.pinca = d;
      return;
    }
    const dx = ev.clientX - antes.x;
    const dy = ev.clientY - antes.y;
    this.percurso += Math.abs(dx) + Math.abs(dy);
    if (this.percurso <= 6) return;
    const v = this.quadro();
    const k = v.w / this.svg()!.nativeElement.clientWidth;
    this.quadro.set(limitar({ ...v, x: v.x - dx * k, y: v.y - dy * k }, this.quadroDaArea(this.area()!)));
  }

  onPointerUp(ev: PointerEvent): void {
    if (!this.ponteiros.delete(ev.pointerId)) return;
    this.pinca = 0;
    if (ev.type === 'pointerup' && this.percurso <= 6 && this.alvo !== null) this.tocarMesa(this.alvo);
  }

  tocarMesa(numero: number): void {
    this.aviso.set('');
    this.numeroTocado.set(numero);
    const m = this.mesaTocada();
    if (!m?.cabe) return;
    // Aproxima e deixa a mesa visível acima do painel de confirmação
    const v = this.quadro();
    const w = Math.min(v.w, this.quadroDaArea(this.area()!).w / 2.2);
    const h = (v.h * w) / v.w;
    this.animar(420, (t) => this.quadro.set(interpolar(v, { x: m.x - w / 2, y: m.y - h * 0.3, w, h }, t)));
  }

  escolherMesa(): void {
    this.ir('revisao');
  }

  confirmar(): void {
    const mesa = this.mesaTocada();
    const s = this.sessao();
    if (!mesa || !s || this.ocupado()) return;
    this.erro.set('');
    this.ocupado.set(true);
    this.api.marcar(this.evento, { token: s.token, mesa: mesa.id, quantidade: this.quantidade(), aceite: this.aceite() }).subscribe({
      next: (feita) => {
        this.ocupado.set(false);
        this.voucher.set([feita]);
        this.ir('voucher');
      },
      error: (e: HttpErrorResponse) => {
        this.ocupado.set(false);
        const codigo = e.error?.code;
        const texto = this.mensagemErro(e);
        if (codigo === 'SEM_LUGAR' || codigo === 'MESA_EM_USO') {
          this.ir('mapa');
          this.retomarMapa();
          this.aviso.set(texto);
        } else if (codigo === 'SESSAO_EXPIRADA') {
          this.reiniciar();
          this.erro.set(texto);
        } else if (e.status === 0 || e.status >= 500) {
          // A resposta pode ter se perdido depois de gravar: identificar de novo mostra o que valeu
          this.erro.set(`${texto} Se a dúvida continuar, entre de novo: se a mesa tiver sido marcada, ela aparece.`);
        } else {
          this.erro.set(texto);
        }
      }
    });
  }

  areaDaMesa(numero: number): string {
    return montarNomeArea(numero, this.areas());
  }

  @HostListener('window:resize')
  aoRedimensionar(): void {
    if (this.etapa() !== 'mapa' || !this.layout()) return;
    const area = this.area();
    if (area) {
      cancelAnimationFrame(this.animacao);
      this.progresso.set(1);
      this.alturaMapa.set(this.alturaArea());
      this.quadro.set(this.quadroDaArea(area));
    } else {
      this.mostrarMapaGeral();
    }
  }

  private mensagemErro(e: HttpErrorResponse): string {
    return e?.error?.error || 'Sem conexão com o sistema. Verifique a internet e tente de novo.';
  }
}

function montarNomeArea(numero: number, areas: AreaMapa[]): string {
  return areas.find((a) => numero >= a.de && numero <= a.ate)?.nome ?? '';
}
