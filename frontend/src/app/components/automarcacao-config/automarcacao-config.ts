/**
 * Configuração da automarcação: ligar/desligar, prazo, atendente e diretrizes de cada evento.
 */
import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { toCanvas } from 'qrcode';
import { ButtonModule } from 'primeng/button';
import { ToggleSwitch } from 'primeng/toggleswitch';
import { MessageService } from 'primeng/api';
import { AutomarcacaoConfigService, ConfigAutomarcacao, EventoAutomarcacao, RegistroAutomarcacao, SituacaoIntegracao } from '../../services/automarcacao.service';

@Component({
  selector: 'app-automarcacao-config',
  standalone: true,
  imports: [CommonModule, FormsModule, ButtonModule, ToggleSwitch],
  templateUrl: './automarcacao-config.html',
  styleUrl: './automarcacao-config.scss'
})
export class AutomarcacaoConfigComponent implements OnInit {
  private readonly svc = inject(AutomarcacaoConfigService);
  private readonly message = inject(MessageService);

  readonly eventos: { chave: EventoAutomarcacao; nome: string; rota: string }[] = [
    { chave: 'anonovo', nome: 'Ano Novo', rota: '/marcar-ano-novo' },
    { chave: 'natal', nome: 'Natal', rota: '/marcar-natal' }
  ];
  selecionado = this.eventos[0];
  config: ConfigAutomarcacao | null = null;
  registros: RegistroAutomarcacao[] = [];
  integracao: SituacaoIntegracao | null = null;
  salvando = false;
  qr = '';

  get link(): string {
    return `${location.origin}${this.selecionado.rota}`;
  }

  ngOnInit(): void {
    this.selecionar(this.eventos[0]);
    this.svc.integracao().subscribe((i) => (this.integracao = i));
  }

  selecionar(evento: (typeof this.eventos)[number]): void {
    this.selecionado = evento;
    this.config = null;
    this.registros = [];
    this.qr = '';
    this.cartaz(evento.nome).then((png) => { if (this.selecionado === evento) this.qr = png; });
    this.svc.carregar(evento.chave).subscribe((c) => { if (this.selecionado === evento) this.config = c; });
    this.svc.registros(evento.chave).subscribe((r) => { if (this.selecionado === evento) this.registros = r; });
  }

  /** Cartaz em PNG com o QR Code do link do evento, em tamanho para impressão. */
  private async cartaz(nome: string): Promise<string> {
    const link = this.link;
    const qr = document.createElement('canvas');
    await toCanvas(qr, link, { width: 1200, margin: 4 });
    const folha = document.createElement('canvas');
    folha.width = 1200;
    folha.height = 1560;
    const ctx = folha.getContext('2d')!;
    const escrever = (texto: string, y: number, fonte: string) => {
      ctx.font = `${fonte} Arial, sans-serif`;
      ctx.fillText(texto, 600, y, 1100);
    };
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, folha.width, folha.height);
    ctx.fillStyle = '#000';
    ctx.textAlign = 'center';
    escrever(`Marque sua mesa do ${nome}`, 130, 'bold 76px');
    escrever('Aponte a câmera do celular para o código', 210, '46px');
    ctx.drawImage(qr, 0, 230);
    escrever(link.replace(/^https?:\/\//, ''), 1470, '46px');
    return folha.toDataURL('image/png');
  }

  adicionar(): void {
    this.config?.diretrizes.push({ titulo: '', texto: '' });
  }

  remover(i: number): void {
    this.config?.diretrizes.splice(i, 1);
  }

  mover(i: number, delta: number): void {
    const lista = this.config!.diretrizes;
    [lista[i], lista[i + delta]] = [lista[i + delta], lista[i]];
  }

  salvar(): void {
    if (!this.config) return;
    this.salvando = true;
    this.svc.salvar(this.config).subscribe({
      next: (c) => {
        this.config = c;
        this.salvando = false;
        this.message.add({ severity: 'success', summary: 'Automarcação', detail: c.ativa ? 'Salvo. A automarcação está ligada.' : 'Salvo. A automarcação está desligada.' });
      },
      error: () => (this.salvando = false) // o interceptor já mostra o erro
    });
  }
}
