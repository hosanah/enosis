/**
 * Configuração de rotas do Angular
 * Define navegação entre login e dashboard
 */

import { Routes } from '@angular/router';
import { authGuard } from './guards/auth-guard';
import { MasterLayoutComponent } from './components/layout/component/master-layout';

export const routes: Routes = [
  // Rota de login
  {
    path: 'login',
    loadComponent: () => import('./components/login/login').then(m => m.LoginComponent)
  },

  // Reset de senha
  {
    path: 'reset-password',
    loadComponent: () => import('./components/reset-password/reset-password').then(m => m.ResetPasswordComponent)
  },

  // Mapas públicos de mesas (sem login), um por base: Natal e Ano Novo
  {
    path: 'mapa-natal',
    data: { evento: 'natal' },
    loadComponent: () => import('./components/mapa-mesas/mapa-mesas').then(m => m.MapaMesasComponent)
  },
  {
    path: 'mapa-ano-novo',
    data: { evento: 'anonovo' },
    loadComponent: () => import('./components/mapa-mesas/mapa-mesas').then(m => m.MapaMesasComponent)
  },
  { path: 'mapa-mesas', redirectTo: 'mapa-ano-novo', pathMatch: 'full' },
  {
    path: 'mapa-mesas/:evento',
    loadComponent: () => import('./components/mapa-mesas/mapa-mesas').then(m => m.MapaMesasComponent)
  },

  // Automarcação: o hóspede marca a própria mesa (sem login)
  {
    path: 'marcar-natal',
    title: 'Marque sua mesa',
    data: { evento: 'natal' },
    loadComponent: () => import('./components/automarcacao/automarcacao').then(m => m.AutomarcacaoComponent)
  },
  {
    path: 'marcar-ano-novo',
    title: 'Marque sua mesa',
    data: { evento: 'anonovo' },
    loadComponent: () => import('./components/automarcacao/automarcacao').then(m => m.AutomarcacaoComponent)
  },

  // Rotas protegidas dentro do layout principal
  {
    path: '',
    component: MasterLayoutComponent,
    canActivate: [authGuard],
    children: [
      { path: 'dashboard', loadComponent: () => import('./components/dashboard/dashboard').then(m => m.DashboardComponent) },
      { path: 'users', loadComponent: () => import('./components/users/user-list').then(m => m.UserListComponent) },
      { path: 'users/new', loadComponent: () => import('./components/users/user-form').then(m => m.UserFormComponent) },
      { path: 'users/:id', loadComponent: () => import('./components/users/user-form').then(m => m.UserFormComponent) },
      { path: 'change-password', loadComponent: () => import('./components/change-password/change-password').then(m => m.ChangePasswordComponent) },
      { path: 'reserva-natal', loadComponent: () => import('./components/reserva-natal/reserva-natal').then(m => m.ReservaNatalComponent) },
      { path: 'reserva-ano-novo', loadComponent: () => import('./components/reserva-ano-novo/reserva-ano-novo').then(m => m.ReservaAnoNovoComponent) },
      { path: 'diretrizes', loadComponent: () => import('./components/diretrizes/diretrizes').then(m => m.DiretrizesComponent) },
      { path: 'automarcacao', loadComponent: () => import('./components/automarcacao-config/automarcacao-config').then(m => m.AutomarcacaoConfigComponent) },
      { path: 'relatorios', loadComponent: () => import('./components/relatorios/relatorios').then(m => m.RelatoriosComponent) },
      { path: 'whatsapp', loadComponent: () => import('./components/whatsapp/whatsapp').then(m => m.WhatsAppComponent) },
      
      
      
      { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
      { path: '**', redirectTo: 'dashboard' }
    ]
  }
];
