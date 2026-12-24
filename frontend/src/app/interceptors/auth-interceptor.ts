/**
 * Interceptor HTTP para autenticação
 * Adiciona o token JWT e, se ele tiver vencido, renova e repete a requisição uma vez
 */

import { HttpInterceptorFn, HttpErrorResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError, switchMap } from 'rxjs';
import { AuthService } from '../services/auth';

// Nestas, 401 não significa token vencido
const SEM_RENOVACAO = /\/auth\/(login|refresh|logout|validate)|\/publico\//;

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const authService = inject(AuthService);
  const comToken = (token: string | null) =>
    token ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req;

  return next(comToken(authService.getToken())).pipe(
    catchError((error: HttpErrorResponse) => {
      if (error.status !== 401 || SEM_RENOVACAO.test(req.url)) return throwError(() => error);
      // Se a renovação for recusada, o próprio AuthService encerra a sessão
      return authService.refreshToken().pipe(switchMap(({ token }) => next(comToken(token))));
    })
  );
};
