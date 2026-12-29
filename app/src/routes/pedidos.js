// Rutas de pedidos: listado, detalle y transiciones de estado.
// Toda la lógica de negocio y los errores de estado viven en pkg_pedidos.

import express from 'express';
import {
  bindNum,
  bindOutNum,
  bindStr,
  queryOne,
  queryRows,
  withConnection,
} from '../db.js';
import {
  ESTADOS_PEDIDO,
  HttpError,
  MAX_ENTERO,
  MAX_ID,
  METODOS_PAGO,
  optionalEnum,
  optionalNumber,
  optionalQueryString,
  optionalString,
  parseId,
  requiredInt,
  requiredString,
  requireBody,
} from '../validators.js';
import { SELECT_PEDIDO_RESUMEN, mapMovimiento, mapPedidoResumen } from './dashboard.js';

const SELECT_DETALLE = `
  SELECT d.id_detalle, d.id_producto, p.sku, p.nombre, d.cantidad, d.precio_unitario,
         d.descuento_pct, d.subtotal,
         (p.stock_actual - p.stock_reservado) AS stock_disponible,
         p.stock_actual
    FROM detalle_pedido d
    JOIN productos p ON p.id_producto = d.id_producto`;

const SELECT_MOVIMIENTOS_PEDIDO = `
  SELECT id_movimiento, id_producto, sku, producto, tipo, cantidad, stock_anterior, stock_nuevo,
         costo_unitario, id_pedido, motivo, referencia, usuario, fecha
    FROM v_kardex`;

function mapDetalle(fila) {
  return {
    id_detalle: Number(fila.id_detalle),
    id_producto: Number(fila.id_producto),
    sku: fila.sku,
    nombre: fila.nombre,
    cantidad: Number(fila.cantidad),
    precio_unitario: Number(fila.precio_unitario),
    descuento_pct: Number(fila.descuento_pct),
    subtotal: Number(fila.subtotal),
    stock_disponible: Number(fila.stock_disponible),
    stock_actual: Number(fila.stock_actual),
  };
}

function mapPago(fila) {
  if (!fila) return null;
  return {
    id_pago: Number(fila.id_pago),
    monto: Number(fila.monto),
    metodo: fila.metodo,
    referencia: fila.referencia,
    estado: fila.estado,
    fecha_pago: fila.fecha_pago,
  };
}

async function leerTotales(conn, idPedido) {
  const fila = await queryOne(
    conn,
    'SELECT subtotal, impuesto, total FROM pedidos WHERE id_pedido = :id',
    { id: bindNum(idPedido) }
  );
  if (!fila) throw new HttpError(404, 'Pedido no encontrado');
  return {
    subtotal: Number(fila.subtotal),
    impuesto: Number(fila.impuesto),
    total: Number(fila.total),
  };
}

function validarDescuento(valor) {
  return optionalNumber(valor, 'descuento_pct', { porDefecto: 0, min: 0, max: 100 });
}

export default function crearPedidosRouter() {
  const router = express.Router();

  // GET /api/pedidos?estado=&q=
  router.get('/pedidos', async (req, res) => {
    const estado = optionalEnum(req.query.estado, 'estado', ESTADOS_PEDIDO, null);
    const q = optionalQueryString(req.query.q, 'q', { max: 100 });

    const condiciones = [];
    const binds = {};
    if (estado) {
      condiciones.push('pe.estado = :estado');
      binds.estado = bindStr(estado);
    }
    if (q) {
      condiciones.push('(LOWER(pe.cliente) LIKE :q OR LOWER(pe.cliente_documento) LIKE :q OR TO_CHAR(pe.id_pedido) LIKE :q)');
      binds.q = bindStr(`%${q.toLowerCase()}%`);
    }
    const where = condiciones.length ? ` WHERE ${condiciones.join(' AND ')}` : '';
    const filas = await withConnection((conn) =>
      queryRows(
        conn,
        `SELECT pe.id_pedido, pe.id_cliente, pe.cliente_documento, pe.cliente, pe.fecha_pedido, pe.estado,
                pe.subtotal, pe.impuesto, pe.total, pe.notas, pe.motivo_cancelacion,
                pe.fecha_confirmacion, pe.fecha_pago, pe.fecha_envio, pe.fecha_entrega,
                pe.num_lineas, pe.unidades, pe.metodo_pago, pe.estado_pago, pe.creado_por
           FROM v_pedidos_resumen pe${where}
          ORDER BY pe.fecha_pedido DESC, pe.id_pedido DESC`,
        binds
      )
    );
    res.json(filas.map(mapPedidoResumen));
  });

  // GET /api/pedidos/:id
  router.get('/pedidos/:id', async (req, res) => {
    const id = parseId(req.params.id, 'id');
    const datos = await withConnection(async (conn) => {
      const pedidoFila = await queryOne(
        conn,
        `SELECT pe.id_pedido, pe.id_cliente, pe.cliente_documento, pe.cliente, pe.fecha_pedido, pe.estado,
                pe.subtotal, pe.impuesto, pe.total, pe.notas, pe.motivo_cancelacion,
                pe.fecha_confirmacion, pe.fecha_pago, pe.fecha_envio, pe.fecha_entrega,
                pe.num_lineas, pe.unidades, pe.metodo_pago, pe.estado_pago, pe.creado_por,
                c.email AS cliente_email, c.telefono AS cliente_telefono, c.direccion AS cliente_direccion
           FROM v_pedidos_resumen pe
           JOIN clientes c ON c.id_cliente = pe.id_cliente
          WHERE pe.id_pedido = :id`,
        { id: bindNum(id) }
      );
      if (!pedidoFila) throw new HttpError(404, 'Pedido no encontrado');

      const pedido = {
        ...mapPedidoResumen(pedidoFila),
        cliente_email: pedidoFila.cliente_email,
        cliente_telefono: pedidoFila.cliente_telefono,
        cliente_direccion: pedidoFila.cliente_direccion,
      };

      const detalle = await queryRows(
        conn,
        `${SELECT_DETALLE} WHERE d.id_pedido = :id ORDER BY d.id_detalle ASC`,
        { id: bindNum(id) }
      );
      const pago = await queryOne(
        conn,
        `SELECT id_pago, monto, metodo, referencia, estado, fecha_pago
           FROM pagos WHERE id_pedido = :id`,
        { id: bindNum(id) }
      );
      const movimientos = await queryRows(
        conn,
        `${SELECT_MOVIMIENTOS_PEDIDO} WHERE id_pedido = :id ORDER BY fecha ASC, id_movimiento ASC`,
        { id: bindNum(id) }
      );

      return {
        pedido,
        detalle: detalle.map(mapDetalle),
        pago: mapPago(pago),
        movimientos: movimientos.map(mapMovimiento),
      };
    });
    res.json(datos);
  });

  // POST /api/pedidos  body { id_cliente, notas? }
  router.post('/pedidos', async (req, res) => {
    const body = requireBody(req.body);
    const idCliente = requiredInt(body.id_cliente, 'id_cliente', { min: 1, max: MAX_ID });
    const notas = optionalString(body.notas, 'notas', { max: 400 });
    const idPedido = await withConnection(async (conn) => {
      const resultado = await conn.execute(
        `BEGIN pkg_pedidos.sp_crear_pedido(p_id_cliente => :id_cliente, p_notas => :notas, p_id_pedido => :id_pedido); END;`,
        { id_cliente: bindNum(idCliente), notas: bindStr(notas), id_pedido: bindOutNum() }
      );
      return Number(resultado.outBinds.id_pedido);
    });
    res.status(201).json({ id_pedido: idPedido, estado: 'PENDIENTE' });
  });

  // POST /api/pedidos/:id/detalle  body { id_producto, cantidad, descuento_pct? }
  router.post('/pedidos/:id/detalle', async (req, res) => {
    const idPedido = parseId(req.params.id, 'id');
    const body = requireBody(req.body);
    const idProducto = requiredInt(body.id_producto, 'id_producto', { min: 1, max: MAX_ID });
    const cantidad = requiredInt(body.cantidad, 'cantidad', { min: 1, max: MAX_ENTERO });
    const descuento = validarDescuento(body.descuento_pct);

    const datos = await withConnection(async (conn) => {
      const resultado = await conn.execute(
        `BEGIN
           pkg_pedidos.sp_agregar_detalle(
             p_id_pedido     => :id_pedido,
             p_id_producto   => :id_producto,
             p_cantidad      => :cantidad,
             p_descuento_pct => :descuento,
             p_id_detalle    => :id_detalle);
         END;`,
        {
          id_pedido: bindNum(idPedido),
          id_producto: bindNum(idProducto),
          cantidad: bindNum(cantidad),
          descuento: bindNum(descuento),
          id_detalle: bindOutNum(),
        }
      );
      const totales = await leerTotales(conn, idPedido);
      return { id_detalle: Number(resultado.outBinds.id_detalle), ...totales };
    });
    res.status(201).json(datos);
  });

  // PUT /api/pedidos/:id/detalle/:id_detalle  body { cantidad, descuento_pct? }
  router.put('/pedidos/:id/detalle/:id_detalle', async (req, res) => {
    const idPedido = parseId(req.params.id, 'id');
    const idDetalle = parseId(req.params.id_detalle, 'id_detalle');
    const body = requireBody(req.body);
    const cantidad = requiredInt(body.cantidad, 'cantidad', { min: 1, max: MAX_ENTERO });
    const descuento = validarDescuento(body.descuento_pct);

    const datos = await withConnection(async (conn) => {
      await conn.execute(
        `BEGIN
           pkg_pedidos.sp_actualizar_detalle(
             p_id_pedido     => :id_pedido,
             p_id_detalle    => :id_detalle,
             p_cantidad      => :cantidad,
             p_descuento_pct => :descuento);
         END;`,
        {
          id_pedido: bindNum(idPedido),
          id_detalle: bindNum(idDetalle),
          cantidad: bindNum(cantidad),
          descuento: bindNum(descuento),
        }
      );
      const totales = await leerTotales(conn, idPedido);
      return { id_detalle: idDetalle, ...totales };
    });
    res.json(datos);
  });

  // DELETE /api/pedidos/:id/detalle/:id_detalle
  router.delete('/pedidos/:id/detalle/:id_detalle', async (req, res) => {
    const idPedido = parseId(req.params.id, 'id');
    const idDetalle = parseId(req.params.id_detalle, 'id_detalle');
    const datos = await withConnection(async (conn) => {
      await conn.execute(
        `BEGIN pkg_pedidos.sp_eliminar_detalle(p_id_pedido => :id_pedido, p_id_detalle => :id_detalle); END;`,
        { id_pedido: bindNum(idPedido), id_detalle: bindNum(idDetalle) }
      );
      const totales = await leerTotales(conn, idPedido);
      return { ok: true, ...totales };
    });
    res.json(datos);
  });

  // Transiciones simples: confirmar / enviar / entregar
  const transiciones = [
    { ruta: 'confirmar', procedimiento: 'sp_confirmar_pedido', estado: 'CONFIRMADO' },
    { ruta: 'enviar', procedimiento: 'sp_enviar_pedido', estado: 'ENVIADO' },
    { ruta: 'entregar', procedimiento: 'sp_entregar_pedido', estado: 'ENTREGADO' },
  ];
  for (const t of transiciones) {
    router.post(`/pedidos/:id/${t.ruta}`, async (req, res) => {
      const idPedido = parseId(req.params.id, 'id');
      await withConnection((conn) =>
        conn.execute(`BEGIN pkg_pedidos.${t.procedimiento}(p_id_pedido => :id_pedido); END;`, {
          id_pedido: bindNum(idPedido),
        })
      );
      res.json({ ok: true, id_pedido: idPedido, estado: t.estado });
    });
  }

  // POST /api/pedidos/:id/pago  body { metodo, referencia? }
  router.post('/pedidos/:id/pago', async (req, res) => {
    const idPedido = parseId(req.params.id, 'id');
    const body = requireBody(req.body);
    const metodo = requiredString(body.metodo, 'metodo', { max: 20 }).toUpperCase();
    if (!METODOS_PAGO.includes(metodo)) {
      throw new HttpError(400, 'El método de pago debe ser EFECTIVO, TARJETA o TRANSFERENCIA');
    }
    const referencia = optionalString(body.referencia, 'referencia', { max: 80 });
    await withConnection((conn) =>
      conn.execute(
        `BEGIN pkg_pedidos.sp_marcar_pagado(p_id_pedido => :id_pedido, p_metodo => :metodo, p_referencia => :referencia); END;`,
        { id_pedido: bindNum(idPedido), metodo: bindStr(metodo), referencia: bindStr(referencia) }
      )
    );
    res.json({ ok: true, id_pedido: idPedido, estado: 'PAGADO' });
  });

  // POST /api/pedidos/:id/cancelar  body { motivo }
  router.post('/pedidos/:id/cancelar', async (req, res) => {
    const idPedido = parseId(req.params.id, 'id');
    const body = requireBody(req.body);
    const motivo = requiredString(body.motivo, 'motivo', { max: 300 });
    await withConnection((conn) =>
      conn.execute(
        `BEGIN pkg_pedidos.sp_cancelar_pedido(p_id_pedido => :id_pedido, p_motivo => :motivo); END;`,
        { id_pedido: bindNum(idPedido), motivo: bindStr(motivo) }
      )
    );
    res.json({ ok: true, id_pedido: idPedido, estado: 'CANCELADO' });
  });

  return router;
}

export { SELECT_PEDIDO_RESUMEN };
