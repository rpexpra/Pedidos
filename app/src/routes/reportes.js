// Rutas de reportes y helper compartido para el dashboard.

import express from 'express';
import { bindDate, execCursor, withConnection } from '../db.js';
import { ESTADOS_PEDIDO, HttpError, parseDateOnly } from '../validators.js';

/**
 * Devuelve los 6 estados en orden fijo con cantidad y monto_total (0 si no hay filas).
 * @param {import('oracledb').Connection} conn
 */
export async function obtenerPedidosPorEstado(conn) {
  const filas = await execCursor(conn, 'BEGIN pkg_reportes.sp_pedidos_por_estado(:cursor); END;');
  const mapa = new Map();
  for (const f of filas) {
    mapa.set(String(f.estado || '').toUpperCase(), f);
  }
  return ESTADOS_PEDIDO.map((estado) => {
    const fila = mapa.get(estado);
    return {
      estado,
      cantidad: fila ? Number(fila.cantidad) : 0,
      monto_total: fila ? Number(fila.monto_total) : 0,
    };
  });
}

export default function crearReportesRouter() {
  const router = express.Router();

  // GET /api/reportes/ventas-por-producto?desde=YYYY-MM-DD&hasta=YYYY-MM-DD
  router.get('/reportes/ventas-por-producto', async (req, res) => {
    const desde = parseDateOnly(req.query.desde, 'desde');
    const hasta = parseDateOnly(req.query.hasta, 'hasta');
    if (desde && hasta && desde.getTime() > hasta.getTime()) {
      throw new HttpError(400, 'La fecha desde no puede ser posterior a la fecha hasta');
    }
    const filas = await withConnection((conn) =>
      execCursor(
        conn,
        'BEGIN pkg_reportes.sp_ventas_por_producto(:desde, :hasta, :cursor); END;',
        { desde: bindDate(desde), hasta: bindDate(hasta) }
      )
    );
    res.json(
      filas.map((f) => ({
        id_producto: Number(f.id_producto),
        sku: f.sku,
        producto: f.producto,
        categoria: f.categoria,
        unidades_vendidas: Number(f.unidades_vendidas),
        ingresos: Number(f.ingresos),
        costo_estimado: Number(f.costo_estimado),
        utilidad_estimada: Number(f.utilidad_estimada),
      }))
    );
  });

  // GET /api/reportes/pedidos-por-estado
  router.get('/reportes/pedidos-por-estado', async (req, res) => {
    const filas = await withConnection((conn) => obtenerPedidosPorEstado(conn));
    res.json(filas);
  });

  // GET /api/reportes/inventario-por-categoria
  router.get('/reportes/inventario-por-categoria', async (req, res) => {
    const filas = await withConnection((conn) =>
      execCursor(conn, 'BEGIN pkg_reportes.sp_inventario_por_categoria(:cursor); END;')
    );
    res.json(
      filas.map((f) => ({
        id_categoria: Number(f.id_categoria),
        categoria: f.categoria,
        productos: Number(f.productos),
        unidades: Number(f.unidades),
        valor_compra: Number(f.valor_compra),
        valor_venta: Number(f.valor_venta),
      }))
    );
  });

  return router;
}
