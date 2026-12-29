// Rutas de administración y salud: /api/health, /api/admin/estado, /api/admin/inicializar.

import express from 'express';
import { getPool, getPoolConfig, queryOne, withConnection } from '../db.js';
import { serviceNameFromConnectString } from '../config.js';
import { deploySchema, getAdminStatus } from '../deploy.js';
import { HttpError, requireBody } from '../validators.js';

function mensajeConexion(err) {
  const codigo = err?.errorNum;
  const texto = String(err?.message || 'error desconocido').trim();
  if (codigo === 1017 || /ORA-01017/.test(texto)) {
    return 'credenciales inválidas (revisa DB_USER y DB_PASSWORD)';
  }
  if ([12541, 12514, 12505, 12545, 12560, 12170].includes(codigo) || /ORA-(12541|12514|12505|12545|12560|12170)/.test(texto)) {
    return 'el servicio de Oracle no está disponible en la dirección configurada';
  }
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|DPI-1047|NJS-\d+/.test(texto)) {
    return 'no se pudo establecer la conexión con el servidor de base de datos';
  }
  return texto.split('\n')[0];
}

export default function crearAdminRouter({ allowDbInit = false, config = null } = {}) {
  const router = express.Router();

  // GET /api/health
  router.get('/health', async (req, res) => {
    let conn = null;
    try {
      conn = await getPool().getConnection();
      const usuarioFila = await queryOne(conn, 'SELECT USER AS usuario FROM dual');
      const versionFila = await queryOne(
        conn,
        'SELECT version FROM product_component_version WHERE rownum = 1'
      );
      const estado = await getAdminStatus(conn, { allowDbInit });
      const connectString = config?.dbConnectString || getPoolConfig()?.dbConnectString || '';
      res.json({
        ok: true,
        db: {
          conectada: true,
          usuario: usuarioFila?.usuario ?? null,
          servicio: serviceNameFromConnectString(connectString),
          version: versionFila?.version ?? null,
          esquema_listo: estado.esquema_listo,
          objetos_validos: estado.total_validos,
          objetos_invalidos: estado.invalidos,
        },
      });
    } catch (err) {
      console.error('[health] Sin conexión con Oracle:', err?.message || err);
      res.status(503).json({
        ok: false,
        error: `No se pudo conectar a Oracle: ${mensajeConexion(err)}. ¿Está iniciado el contenedor oracle19c?`,
      });
    } finally {
      if (conn) {
        try {
          await conn.close();
        } catch (err) {
          console.error('[health] Error al liberar conexión:', err.message);
        }
      }
    }
  });

  // GET /api/admin/estado
  router.get('/admin/estado', async (req, res) => {
    const estado = await withConnection((conn) => getAdminStatus(conn, { allowDbInit }));
    res.json(estado);
  });

  // POST /api/admin/inicializar  body { modo: 'init' | 'reset', confirmacion }
  router.post('/admin/inicializar', async (req, res) => {
    if (!allowDbInit) {
      throw new HttpError(403, 'La inicialización web está deshabilitada (ALLOW_DB_INIT=false)');
    }
    const body = requireBody(req.body);
    const modo = body.modo;
    if (modo !== 'init' && modo !== 'reset') {
      throw new HttpError(400, 'Modo inválido. Usa "init" para inicializar o "reset" para restablecer');
    }
    const esperado = modo === 'init' ? 'INICIALIZAR' : 'RESTABLECER';
    if (body.confirmacion !== esperado) {
      throw new HttpError(400, `Confirmación incorrecta. Escribe ${esperado} exactamente para continuar`);
    }

    const estado = await withConnection(async (conn) => {
      if (modo === 'init') {
        const actual = await getAdminStatus(conn, { allowDbInit });
        if (actual.esquema_listo) {
          throw new HttpError(
            409,
            'La base de datos ya está inicializada. Usa el modo restablecer si quieres borrarla y recrearla.'
          );
        }
      }
      const resultado = await deploySchema(conn, { reset: modo === 'reset', allowDbInit });
      const { pasos, ...limpio } = resultado;
      if (pasos) {
        console.log(`[admin] Despliegue (${modo}) completado: ${pasos.map((p) => `${p.archivo}(${p.sentencias})`).join(', ')}`);
      }
      return limpio;
    });

    res.json({
      ok: true,
      modo,
      mensaje: modo === 'init' ? 'Base de datos inicializada correctamente' : 'Base de datos restablecida correctamente',
      estado,
    });
  });

  return router;
}
