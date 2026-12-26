import { Injectable, inject } from '@angular/core';
import { HttpBackend, HttpClient } from '@angular/common/http';
import { Observable, catchError, map, of, shareReplay, switchMap } from 'rxjs';
import { environment } from '../../environments/environment';

export type EventoAutomarcacao = 'natal' | 'anonovo';

export interface DiretrizEvento {
  titulo: string;
  texto: string;
}

export interface SituacaoAutomarcacao {
  situacao: 'aberta' | 'encerrada' | 'desligada';
  dataEvento: string;
  whatsapp: string;
  diretrizes: DiretrizEvento[];
}

export interface MesaLugares {
  id: number;
  nummesa: number;
  total: number;
  livres: number;
}

export interface MarcacaoFeita {
  nummesa: number;
  quantidade: number;
}

export interface Identificacao {
  token: string;
  reserva: { numreserva: string; coduh: string; nome: string; totalHospedes: number };
  marcacoes: MarcacaoFeita[];
}

export interface DadosIdentificacao {
  numreserva?: string;
  apartamento?: string;
  checkin?: string;
  checkout?: string;
}

export interface ConfigAutomarcacao {
  evento: EventoAutomarcacao;
  ativa: boolean;
  dataEvento: string;
  prazo: string;
  whatsapp: string;
  diretrizes: DiretrizEvento[];
}

export interface RegistroAutomarcacao {
  id: number;
  numreserva: string;
  coduh: string;
  nummesa: string;
  quantidade: number;
  created_at: string;
}

/** Troca de dados com o hotel pelo n8n. Só existe quando a API roda em modo local. */
export interface SituacaoIntegracao {
  cargas: Partial<Record<'hospedes' | 'mesas' | 'uhs', { recebidaEm: string; linhas: number }>>;
  aguardando: number;
  conflitos: { evento: EventoAutomarcacao; nummesa: number | string; coduh: string | null; numreserva: string | null; cadeiras: number }[];
}

/** Rotas públicas usadas pelo hóspede, sem login. */
@Injectable({ providedIn: 'root' })
export class AutomarcacaoService {
  // HttpBackend ignora os interceptors (login, loading global e toasts de erro).
  private readonly http = new HttpClient(inject(HttpBackend));

  // automarcacao.json permite trocar o endereço da API para acesso externo sem novo build.
  private readonly base$ = this.http.get<{ apiUrl?: string }>('automarcacao.json').pipe(
    map((c) => (c?.apiUrl || environment.apiUrl).replace(/\/+$/, '')),
    catchError(() => of(environment.apiUrl)),
    map((url) => `${url}/publico/automarcacao`),
    shareReplay(1)
  );

  situacao(evento: string): Observable<SituacaoAutomarcacao> {
    return this.get(evento);
  }

  mesas(evento: string): Observable<MesaLugares[]> {
    return this.get(`${evento}/mesas`);
  }

  identificar(evento: string, dados: DadosIdentificacao): Observable<Identificacao> {
    return this.post(`${evento}/identificar`, dados);
  }

  marcar(evento: string, dados: { token: string; mesa: number; quantidade: number; aceite: boolean }): Observable<MarcacaoFeita> {
    return this.post(`${evento}/marcar`, dados);
  }

  private get<T>(rota: string): Observable<T> {
    return this.base$.pipe(switchMap((b) => this.http.get<{ data: T }>(`${b}/${rota}`)), map((r) => r.data));
  }

  private post<T>(rota: string, corpo: unknown): Observable<T> {
    return this.base$.pipe(switchMap((b) => this.http.post<{ data: T }>(`${b}/${rota}`, corpo)), map((r) => r.data));
  }
}

/** Configuração feita pelos usuários do sistema. */
@Injectable({ providedIn: 'root' })
export class AutomarcacaoConfigService {
  private readonly http = inject(HttpClient);
  private readonly url = `${environment.apiUrl}/automarcacao`;

  carregar(evento: EventoAutomarcacao): Observable<ConfigAutomarcacao> {
    return this.http.get<{ data: ConfigAutomarcacao }>(`${this.url}/${evento}/config`).pipe(map((r) => r.data));
  }

  salvar(config: ConfigAutomarcacao): Observable<ConfigAutomarcacao> {
    return this.http.put<{ data: ConfigAutomarcacao }>(`${this.url}/${config.evento}/config`, config).pipe(map((r) => r.data));
  }

  registros(evento: EventoAutomarcacao): Observable<RegistroAutomarcacao[]> {
    return this.http.get<{ data: RegistroAutomarcacao[] }>(`${this.url}/${evento}/registros`).pipe(map((r) => r.data));
  }

  integracao(): Observable<SituacaoIntegracao | null> {
    return this.http.get<{ data: SituacaoIntegracao | null }>(`${this.url}/integracao/situacao`).pipe(map((r) => r.data));
  }
}
