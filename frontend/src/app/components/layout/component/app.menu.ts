import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { MenuItem } from 'primeng/api';
import { AppMenuitem } from './app.menuitem';

@Component({
  selector: 'app-menu',
  standalone: true,
  imports: [CommonModule, AppMenuitem, RouterModule],
  template: `<ul class="layout-menu">
        <ng-container *ngFor="let item of model; let i = index">
            <li app-menuitem *ngIf="!item.separator" [item]="item" [index]="i" [root]="true"></li>
            <li *ngIf="item.separator" class="menu-separator"></li>
        </ng-container>
    </ul> `
})
export class AppMenu {
  model: MenuItem[] = [];

  ngOnInit() {
    this.model = [
      {
        label: 'Home',
        items: [{ label: 'Dashboard', icon: 'pi pi-fw pi-home', routerLink: ['/'] }]
      },
      {
        label: 'Operacional',
        items: [
          { label: 'Reserva Natal', icon: 'pi pi-fw pi-gift', routerLink: ['/reserva-natal'] },
          { label: 'Reserva Ano Novo', icon: 'pi pi-fw pi-calendar', routerLink: ['/reserva-ano-novo'] },
          { label: 'Mapa Natal', icon: 'pi pi-fw pi-map', url: '/mapa-natal', target: '_blank' },
          { label: 'Mapa Ano Novo', icon: 'pi pi-fw pi-map', url: '/mapa-ano-novo', target: '_blank' },
          { label: 'Automarcação', icon: 'pi pi-fw pi-mobile', routerLink: ['/automarcacao'] },
          { label: 'WhatsApp', icon: 'pi pi-fw pi-whatsapp', routerLink: ['/whatsapp'] },
          { label: 'Diretrizes', icon: 'pi pi-fw pi-cog', routerLink: ['/diretrizes'] },
          { label: 'Relatórios', icon: 'pi pi-fw pi-file', routerLink: ['/relatorios'] }
        ]
      },
      {
        label: 'Cadastros',
        items: [
            { label: 'Usuários', icon: 'pi pi-fw pi pi-user', routerLink: ['/users'] },
            
        ]
      },
    ];
  }
}


