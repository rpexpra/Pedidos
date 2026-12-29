// Construye la aplicación Express (API REST + estáticos + manejo central de errores).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { HttpError, requireBody } from './validators.js';
import crearAdminRouter from './routes/admin.js';
import crearDashboardRouter from './routes/dashboard.js';
import crearCatalogoRouter from './routes/catalogo.js';
import crearClientesRouter from './routes/clientes.js';
import crearPedidosRouter from './routes/pedidos.js';
import crearInventarioRouter from './routes/inventario.js';
import crearReportesRouter from './routes/reportes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR_POR_DEFECTO = path.resolve(APP_ROOT, 'public');

const CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:";

function aplicarHeadersSeguridad(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CSP);
  next();
}

function codigoOracle(err) {
  if (err && Number.isInteger(err.errorNum)) return err.errorNum;
  const m = /ORA-(\d{5})/.exec(String(err?.message || ''));
  return m ? Number(m[1]) : null;
}

/** Primer renglón del mensaje Oracle sin el prefijo "ORA-xxxxx: ". */
function mensajeOracleLimpio(err) {
  const primera = String(err?.message || '')
    .split(/\r?\n/)[0]
    .trim();
  return primera.replace(/^ORA-\d{5}:\s*/i, '').trim();
}

function responderErrorOracle(err, res) {
  const codigo = codigoOracle(err);

  // Errores de negocio de los paquetes (RAISE_APPLICATION_ERROR -20001..-20199)
  if (codigo !== null && codigo >= 20000 && codigo <= 20999) {
    const mensaje = mensajeOracleLimpio(err) || 'La operación no cumple las reglas de negocio';
    res.status(400).json({ error: mensaje });
    return true;
  }

  switch (codigo) {
    case 1:
      res.status(409).json({ error: 'Ya existe un registro con ese valor único' });
      return true;
    case 2291:
    case 2292:
      res.status(409).json({ error: 'El registro está relacionado con otros datos' });
      return true;
    case 1400:
      res.status(400).json({ error: 'Falta un dato obligatorio' });
      return true;
    case 12899:
      res.status(400).json({ error: 'Uno de los valores excede la longitud permitida' });
      return true;
    case 1722:
      res.status(400).json({ error: 'Uno de los valores numéricos tiene un formato inválido' });
      return true;
    case 1438:
      res.status(400).json({ error: 'Uno de los valores numéricos excede el rango permitido' });
      return true;
    case 2290:
      res.status(400).json({ error: 'El valor no cumple una restricción de la base de datos' });
      return true;
    case 955:
      res.status(409).json({
        error: 'Ya existen objetos en la base de datos. Usa el modo restablecer para borrarla y recrearla.',
      });
      return true;
    default:
      return false;
  }
}

export function createApp({ allowDbInit = false, config = null, publicDir = null } = {}) {
  const app = express();
  app.disable('x-powered-by');

  // Headers de seguridad en todas las respuestas (incluidos errores y estáticos)
  app.use(aplicarHeadersSeguridad);

  // Parseo de JSON con límite; el error de JSON mal formado lo traduce el handler central
  app.use(express.json({ limit: '100kb' }));

  // API REST
  app.use('/api', crearAdminRouter({ allowDbInit, config }));
  app.use('/api', crearDashboardRouter());
  app.use('/api', crearCatalogoRouter());
  app.use('/api', crearClientesRouter());
  app.use('/api', crearPedidosRouter());
  app.use('/api', crearInventarioRouter());
  app.use('/api', crearReportesRouter());

  // Cualquier otra ruta /api/* es 404 JSON
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Recurso no encontrado' });
  });

  // Frontend estático (SPA autocontenida). Si public/index.html aún no existe, no falla.
  const dirPublico = publicDir || PUBLIC_DIR_POR_DEFECTO;
  const indexHtml = path.join(dirPublico, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.use(express.static(dirPublico, { index: 'index.html', redirect: false }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      return res.sendFile(indexHtml);
    });
  }

  // Handler central de errores
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);

    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }

    // Errores de express.json / body-parser
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'JSON inválido' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'El cuerpo de la solicitud es demasiado grande' });
    }
    if (err && (err.type === 'charset.unsupported' || err.type === 'encoding.unsupported')) {
      return res.status(415).json({ error: 'Codificación de la solicitud no soportada' });
    }
    if (err instanceof SyntaxError && err.status === 400) {
      return res.status(400).json({ error: 'JSON inválido' });
    }
    if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: 'Solicitud inválida' });
    }

    // Errores de Oracle con significado de negocio
    if (responderErrorOracle(err, res)) return undefined;

    // Cualquier otro error: se registra completo solo en consola del servidor
    console.error('[api] Error interno en', req.method, req.originalUrl, '->', err);
    return res.status(500).json({ error: 'Error interno del servidor' });
  });

  return app;
}

export { requireBody };
export default createApp;
