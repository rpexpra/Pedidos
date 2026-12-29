-- =====================================================================
-- 03_vistas.sql
-- Vistas de consulta de "Inventario y Ventas".
-- =====================================================================

CREATE OR REPLACE VIEW v_productos AS
SELECT p.id_producto,
       p.sku,
       p.nombre,
       p.descripcion,
       p.id_categoria,
       c.nombre AS categoria,
       p.id_proveedor,
       pr.nombre AS proveedor,
       p.precio_compra,
       p.precio_venta,
       p.stock_actual,
       p.stock_reservado,
       (p.stock_actual - p.stock_reservado) AS stock_disponible,
       p.stock_minimo,
       p.stock_maximo,
       p.activo,
       CASE WHEN p.stock_actual <= p.stock_minimo THEN 1 ELSE 0 END AS bajo_stock,
       p.creado_en,
       p.actualizado_en
  FROM productos p
  JOIN categorias c ON c.id_categoria = p.id_categoria
  LEFT JOIN proveedores pr ON pr.id_proveedor = p.id_proveedor;

CREATE OR REPLACE VIEW v_kardex AS
SELECT m.id_movimiento,
       m.id_producto,
       p.sku,
       p.nombre AS producto,
       m.tipo,
       m.cantidad,
       m.stock_anterior,
       m.stock_nuevo,
       m.costo_unitario,
       m.id_pedido,
       m.motivo,
       m.referencia,
       m.usuario,
       m.fecha
  FROM inventario_movimientos m
  JOIN productos p ON p.id_producto = m.id_producto;

CREATE OR REPLACE VIEW v_pedidos_resumen AS
SELECT pe.id_pedido,
       pe.id_cliente,
       cl.documento AS cliente_documento,
       cl.nombre AS cliente,
       pe.fecha_pedido,
       pe.estado,
       pe.subtotal,
       pe.impuesto,
       pe.total,
       pe.notas,
       pe.motivo_cancelacion,
       pe.fecha_confirmacion,
       pe.fecha_pago,
       pe.fecha_envio,
       pe.fecha_entrega,
       (SELECT COUNT(*) FROM detalle_pedido d WHERE d.id_pedido = pe.id_pedido) AS num_lineas,
       (SELECT NVL(SUM(d.cantidad), 0) FROM detalle_pedido d WHERE d.id_pedido = pe.id_pedido) AS unidades,
       pg.metodo AS metodo_pago,
       pg.estado AS estado_pago,
       pe.creado_por
  FROM pedidos pe
  JOIN clientes cl ON cl.id_cliente = pe.id_cliente
  LEFT JOIN pagos pg ON pg.id_pedido = pe.id_pedido;

CREATE OR REPLACE VIEW v_ventas_por_producto AS
SELECT p.id_producto,
       p.sku,
       p.nombre AS producto,
       c.nombre AS categoria,
       SUM(d.cantidad) AS unidades_vendidas,
       ROUND(SUM(d.subtotal), 2) AS ingresos,
       ROUND(SUM(d.cantidad * p.precio_compra), 2) AS costo_estimado,
       ROUND(SUM(d.subtotal) - SUM(d.cantidad * p.precio_compra), 2) AS utilidad_estimada
  FROM detalle_pedido d
  JOIN pedidos pe ON pe.id_pedido = d.id_pedido
  JOIN productos p ON p.id_producto = d.id_producto
  JOIN categorias c ON c.id_categoria = p.id_categoria
 WHERE pe.estado IN ('ENVIADO', 'ENTREGADO')
 GROUP BY p.id_producto, p.sku, p.nombre, c.nombre
 ORDER BY ingresos DESC, producto;

CREATE OR REPLACE VIEW v_inventario_por_categoria AS
SELECT c.id_categoria,
       c.nombre AS categoria,
       COUNT(p.id_producto) AS productos,
       NVL(SUM(p.stock_actual), 0) AS unidades,
       NVL(ROUND(SUM(p.stock_actual * p.precio_compra), 2), 0) AS valor_compra,
       NVL(ROUND(SUM(p.stock_actual * p.precio_venta), 2), 0) AS valor_venta
  FROM categorias c
  LEFT JOIN productos p ON p.id_categoria = c.id_categoria AND p.activo = 'S'
 GROUP BY c.id_categoria, c.nombre
 ORDER BY categoria;

CREATE OR REPLACE VIEW v_pedidos_por_estado AS
SELECT estado,
       COUNT(*) AS cantidad,
       NVL(ROUND(SUM(total), 2), 0) AS monto_total
  FROM pedidos
 GROUP BY estado;
