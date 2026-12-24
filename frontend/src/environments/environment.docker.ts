import { environment as producao } from './environment.production';

// No container, o nginx entrega a tela e repassa /api para a API (docker/nginx.conf.template)
export const environment = { ...producao, apiUrl: '/api' };
