// Rutas de inventario: kardex y movimientos (entradas, salidas, ajustes).

import express from 'express';
import { bindNum, bindOutNum, bindStr, queryOne, queryRows, withConnection } from '../db.js';
import {
  MAX_ENTERO,
  MAX_ID,
  TIPOS_MOVIMIENTO,
  optionalEnum,
  optionalNumber,
  optionalQueryInt,
  optionalString,
  parseId,
  requiredInt,
  requireBody,
} from '../validators.js';
import { mapMovimiento } from './dashboard.js';

const SELECT_KARDEX = `
  SELECT id_movimiento, id_producto, sku, producto, tipo, cantidad, stock_anterior, stock_nuevo,
         costo_unitario, id_pedido, motivo, referencia, usuario, fecha
    FROM v_kardex`;

async function leerStockActual(conn, idProducto) {
  const fila = await queryOne(
    conn,
    'SELECT stock_actual FROM productos WHERE id_producto = :id',
    { id: bindNum(idProducto) }
  );
  return fila ? Number(fila.stock_actual) : null;
}

export default function crearInventarioRouter() {
  const router = express.Router();

  // GET /api/inventario/movimientos?producto=&tipo=&limite=
  router.get('/inventario/movimientos', async (req, res) => {
    const producto = optionalQueryInt(req.query.producto, 'producto', { min: 1, max: MAX_ID });
    const tipo = optionalEnum(req.query.tipo, 'tipo', TIPOS_MOVIMIENTO, null);
    const limite = optionalQueryInt(req.query.limite, 'limite', { min: 1, max: 500 }) ?? 100;

    const condiciones = [];
    const binds = { limite: bindNum(limite) };
    if (producto !== null) {
      condiciones.push('id_producto = :producto');
      binds.producto = bindNum(producto);
    }
    if (tipo) {
      condiciones.push('tipo = :tipo');
      binds.tipo = bindStr(tipo);
    }
    const where = condiciones.length ? ` WHERE ${condiciones.join(' AND ')}` : '';
    const filas = await withConnection((conn) =>
      queryRows(
        conn,
        `SELECT * FROM (
           ${SELECT_KARDEX}${where}
            ORDER BY fecha DESC, id_movimiento DESC
         ) WHERE ROWNUM <= :limite`,
        binds
      )
    );
    res.json(filas.map(mapMovimiento));
  });

  // POST /api/inventario/entradas  body { id_producto, cantidad, costo_unitario?, motivo?, referencia? }
  router.post('/inventario/entradas', async (req, res) => {
    const body = requireBody(req.body);
    const idProducto = requiredInt(body.id_producto, 'id_producto', { min: 1, max: MAX_ID });
    const cantidad = requiredInt(body.cantidad, 'cantidad', { min: 1, max: MAX_ENTERO });
    const costo = optionalNumber(body.costo_unitario, 'costo_unitario', { porDefecto: null, min: 0 });
    const motivo = optionalString(body.motivo, 'motivo', { max: 200 });
    const referencia = optionalString(body.referencia, 'referencia', { max: 80 });

    const datos = await withConnection(async (conn) => {
      const resultado = await conn.execute(
        `BEGIN
           pkg_inventario.sp_crear_entrada(
             p_id_producto     => :id_producto,
             p_cantidad        => :cantidad,
             p_costo_unitario  => :costo_unitario,
             p_motivo          => :motivo,
             p_referencia      => :referencia,
             p_id_movimiento   => :id_movimiento);
         END;`,
        {
          id_producto: bindNum(idProducto),
          cantidad: bindNum(cantidad),
          costo_unitario: bindNum(costo),
          motivo: bindStr(motivo),
          referencia: bindStr(referencia),
          id_movimiento: bindOutNum(),
        }
      );
      const stockNuevo = await leerStockActual(conn, idProducto);
      return { id_movimiento: Number(resultado.outBinds.id_movimiento), stock_nuevo: stockNuevo };
    });
    res.status(201).json(datos);
  });

  // POST /api/inventario/salidas  body { id_producto, cantidad, motivo?, referencia? }
  router.post('/inventario/salidas', async (req, res) => {
    const body = requireBody(req.body);
    const idProducto = requiredInt(body.id_producto, 'id_producto', { min: 1, max: MAX_ID });
    const cantidad = requiredInt(body.cantidad, 'cantidad', { min: 1, max: MAX_ENTERO });
    const motivo = optionalString(body.motivo, 'motivo', { max: 200 });
    const referencia = optionalString(body.referencia, 'referencia', { max: 80 });

    const datos = await withConnection(async (conn) => {
      const resultado = await conn.execute(
        `BEGIN
           pkg_inventario.sp_registrar_salida(
             p_id_producto     => :id_producto,
             p_cantidad        => :cantidad,
             p_motivo          => :motivo,
             p_referencia      => :referencia,
             p_id_movimiento   => :id_movimiento);
         END;`,
        {
          id_producto: bindNum(idProducto),
          cantidad: bindNum(cantidad),
          motivo: bindStr(motivo),
          referencia: bindStr(referencia),
          id_movimiento: bindOutNum(),
        }
      );
      const stockNuevo = await leerStockActual(conn, idProducto);
      return { id_movimiento: Number(resultado.outBinds.id_movimiento), stock_nuevo: stockNuevo };
    });
    res.status(201).json(datos);
  });

  // POST /api/inventario/ajustes  body { id_producto, nuevo_stock, motivo? }
  router.post('/inventario/ajustes', async (req, res) => {
    const body = requireBody(req.body);
    const idProducto = requiredInt(body.id_producto, 'id_producto', { min: 1, max: MAX_ID });
    const nuevoStock = requiredInt(body.nuevo_stock, 'nuevo_stock', { min: 0, max: MAX_ENTERO });
    const motivo = optionalString(body.motivo, 'motivo', { max: 200 });

    const datos = await withConnection(async (conn) => {
      const resultado = await conn.execute(
        `BEGIN
           pkg_inventario.sp_ajustar_stock(
             p_id_producto    => :id_producto,
             p_nuevo_stock    => :nuevo_stock,
             p_motivo         => :motivo,
             p_id_movimiento  => :id_movimiento);
         END;`,
        {
          id_producto: bindNum(idProducto),
          nuevo_stock: bindNum(nuevoStock),
          motivo: bindStr(motivo),
          id_movimiento: bindOutNum(),
        }
      );
      const stockNuevo = await leerStockActual(conn, idProducto);
      return { id_movimiento: Number(resultado.outBinds.id_movimiento), stock_nuevo: stockNuevo };
    });
    res.status(201).json(datos);
  });

  return router;
}
