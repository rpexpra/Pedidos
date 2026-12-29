// Ruta del panel principal (dashboard).

import express from 'express';
import { bindNum, queryOne, queryRows, withConnection } from '../db.js';
import { obtenerPedidosPorEstado } from './reportes.js';

const SELECT_PRODUCTO = `
  SELECT id_producto, sku, nombre, descripcion, id_categoria, categoria, id_proveedor, proveedor,
         precio_compra, precio_venta, stock_actual, stock_reservado, stock_disponible,
         stock_minimo, stock_maximo, activo, bajo_stock
    FROM v_productos`;

const SELECT_MOVIMIENTO = `
  SELECT id_movimiento, id_producto, sku, producto, tipo, cantidad, stock_anterior, stock_nuevo,
         costo_unitario, id_pedido, motivo, referencia, usuario, fecha
    FROM v_kardex`;

const SELECT_PEDIDO_RESUMEN = `
  SELECT id_pedido, id_cliente, cliente_documento, cliente, fecha_pedido, estado, subtotal, impuesto, total,
         notas, motivo_cancelacion, fecha_confirmacion, fecha_pago, fecha_envio, fecha_entrega,
         num_lineas, unidades, metodo_pago, estado_pago, creado_por
    FROM v_pedidos_resumen`;

function mapProducto(fila) {
  return {
    ...fila,
    activo: fila.activo === 'S',
    bajo_stock: Number(fila.bajo_stock) === 1,
    precio_compra: Number(fila.precio_compra),
    precio_venta: Number(fila.precio_venta),
  };
}

export function mapMovimiento(fila) {
  return {
    ...fila,
    id_movimiento: Number(fila.id_movimiento),
    id_producto: Number(fila.id_producto),
    cantidad: Number(fila.cantidad),
    stock_anterior: Number(fila.stock_anterior),
    stock_nuevo: Number(fila.stock_nuevo),
    costo_unitario: fila.costo_unitario === null || fila.costo_unitario === undefined ? null : Number(fila.costo_unitario),
    id_pedido: fila.id_pedido === null || fila.id_pedido === undefined ? null : Number(fila.id_pedido),
  };
}

export function mapPedidoResumen(fila) {
  return {
    ...fila,
    id_pedido: Number(fila.id_pedido),
    id_cliente: Number(fila.id_cliente),
    subtotal: Number(fila.subtotal),
    impuesto: Number(fila.impuesto),
    total: Number(fila.total),
    num_lineas: Number(fila.num_lineas),
    unidades: Number(fila.unidades),
  };
}

export { SELECT_MOVIMIENTO, SELECT_PEDIDO_RESUMEN, SELECT_PRODUCTO };

export default function crearDashboardRouter() {
  const router = express.Router();

  router.get('/dashboard', async (req, res) => {
    const datos = await withConnection(async (conn) => {
      const resumenFila = await queryOne(
        conn,
        `SELECT
           (SELECT COUNT(*) FROM productos WHERE activo = 'S') AS productos_activos,
           (SELECT COUNT(*) FROM productos WHERE activo = 'S' AND stock_actual <= stock_minimo) AS productos_bajo_stock,
           (SELECT NVL(SUM(stock_actual), 0) FROM productos WHERE activo = 'S') AS unidades_stock,
           (SELECT NVL(ROUND(SUM(stock_actual * precio_compra), 2), 0) FROM productos WHERE activo = 'S') AS valor_inventario,
           (SELECT COUNT(*) FROM clientes WHERE activo = 'S') AS clientes_activos,
           (SELECT COUNT(*) FROM pedidos WHERE estado IN ('PENDIENTE', 'CONFIRMADO', 'PAGADO')) AS pedidos_abiertos,
           (SELECT COUNT(*) FROM pedidos WHERE fecha_pedido >= TRUNC(SYSDATE, 'MM') AND estado <> 'CANCELADO') AS pedidos_mes,
           (SELECT NVL(ROUND(SUM(total), 2), 0) FROM pedidos
             WHERE estado IN ('ENVIADO', 'ENTREGADO') AND fecha_envio >= TRUNC(SYSDATE, 'MM')) AS ventas_mes,
           (SELECT NVL(ROUND(SUM(total), 2), 0) FROM pedidos WHERE estado IN ('ENVIADO', 'ENTREGADO')) AS ventas_totales
          FROM dual`
      );

      const resumen = {
        productos_activos: Number(resumenFila.productos_activos),
        productos_bajo_stock: Number(resumenFila.productos_bajo_stock),
        unidades_stock: Number(resumenFila.unidades_stock),
        valor_inventario: Number(resumenFila.valor_inventario),
        clientes_activos: Number(resumenFila.clientes_activos),
        pedidos_abiertos: Number(resumenFila.pedidos_abiertos),
        pedidos_mes: Number(resumenFila.pedidos_mes),
        ventas_mes: Number(resumenFila.ventas_mes),
        ventas_totales: Number(resumenFila.ventas_totales),
      };

      const stockBajo = await queryRows(
        conn,
        `${SELECT_PRODUCTO}
          WHERE activo = 'S' AND stock_actual <= stock_minimo
          ORDER BY (stock_actual - stock_minimo) ASC, nombre ASC`
      );

      const movimientos = await queryRows(
        conn,
        `SELECT * FROM (
           ${SELECT_MOVIMIENTO}
            ORDER BY fecha DESC, id_movimiento DESC
         ) WHERE ROWNUM <= :limite`,
        { limite: bindNum(8) }
      );

      const pedidosPorEstado = await obtenerPedidosPorEstado(conn);

      const ultimosPedidos = await queryRows(
        conn,
        `SELECT * FROM (
           ${SELECT_PEDIDO_RESUMEN}
            ORDER BY fecha_pedido DESC, id_pedido DESC
         ) WHERE ROWNUM <= :limite`,
        { limite: bindNum(6) }
      );

      return {
        resumen,
        stock_bajo: stockBajo.map(mapProducto),
        movimientos_recientes: movimientos.map(mapMovimiento),
        pedidos_por_estado: pedidosPorEstado,
        ultimos_pedidos: ultimosPedidos.map(mapPedidoResumen),
      };
    });

    res.json(datos);
  });

  return router;
}
