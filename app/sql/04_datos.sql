-- =====================================================================
-- 04_datos.sql
-- Datos de ejemplo de "Inventario y Ventas".
-- Los productos y pedidos se crean llamando a los paquetes para que
-- los IDs, totales y movimientos salgan de la logica real.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Catalogos base y clientes con IDs explicitos; se avanzan sus
--    secuencias para que el siguiente ID sea el correcto.
-- ---------------------------------------------------------------------
DECLARE
BEGIN
  INSERT INTO categorias (id_categoria, nombre, descripcion)
  VALUES (1, UNISTR('Perif\00E9ricos'), UNISTR('Teclados, mouse, aud\00EDfonos y monitores'));

  INSERT INTO categorias (id_categoria, nombre, descripcion)
  VALUES (2, 'Almacenamiento', 'Discos SSD y memorias USB');

  INSERT INTO categorias (id_categoria, nombre, descripcion)
  VALUES (3, 'Conectividad', 'Hubs, routers y cables');

  INSERT INTO categorias (id_categoria, nombre, descripcion)
  VALUES (4, 'Accesorios', UNISTR('C\00E1maras web, bases y mochilas'));

  INSERT INTO proveedores (id_proveedor, nombre, contacto, telefono, email, activo)
  VALUES (1, 'TecnoImport S.A.', UNISTR('Laura G\00F3mez'), '55-1234-5678', 'ventas@tecnoimport.mx', 'S');

  INSERT INTO proveedores (id_proveedor, nombre, contacto, telefono, email, activo)
  VALUES (2, 'Distribuidora Global', UNISTR('Ricardo P\00E9rez'), '55-2345-6789', 'contacto@distglobal.mx', 'S');

  INSERT INTO proveedores (id_proveedor, nombre, contacto, telefono, email, activo)
  VALUES (3, 'Mayoreo Digital', UNISTR('Paola S\00E1nchez'), '55-3456-7890', 'pedidos@mayoreodigital.mx', 'S');

  INSERT INTO clientes (id_cliente, documento, nombre, email, telefono, direccion, activo)
  VALUES (1, 'CLI-001', UNISTR('Ana Mar\00EDa L\00F3pez'), 'ana.lopez@example.com', '55-1111-2222', UNISTR('Av. Reforma 120, Ciudad de M\00E9xico'), 'S');

  INSERT INTO clientes (id_cliente, documento, nombre, email, telefono, direccion, activo)
  VALUES (2, 'CLI-002', UNISTR('Carlos Hern\00E1ndez'), 'carlos.hernandez@example.com', '55-2222-3333', 'Calle Sur 45, Guadalajara', 'S');

  INSERT INTO clientes (id_cliente, documento, nombre, email, telefono, direccion, activo)
  VALUES (3, 'CLI-003', UNISTR('Mar\00EDa Fernanda Ruiz'), 'maria.ruiz@example.com', '55-3333-4444', 'Av. Universidad 300, Monterrey', 'S');

  INSERT INTO clientes (id_cliente, documento, nombre, email, telefono, direccion, activo)
  VALUES (4, 'CLI-004', UNISTR('Jorge Ram\00EDrez'), 'jorge.ramirez@example.com', '55-4444-5555', 'Calle Hidalgo 78, Puebla', 'S');

  INSERT INTO clientes (id_cliente, documento, nombre, email, telefono, direccion, activo)
  VALUES (5, 'CLI-005', UNISTR('Sof\00EDa Torres'), 'sofia.torres@example.com', '55-5555-6666', UNISTR('Blvd. Kukulc\00E1n 12, Canc\00FAn'), 'S');

  INSERT INTO clientes (id_cliente, documento, nombre, email, telefono, direccion, activo)
  VALUES (6, 'CLI-006', UNISTR('Luis \00C1ngel Mendoza'), 'luis.mendoza@example.com', '55-6666-7777', UNISTR('Av. Ju\00E1rez 250, Quer\00E9taro'), 'S');

  EXECUTE IMMEDIATE 'ALTER SEQUENCE seq_categorias RESTART START WITH 5';
  EXECUTE IMMEDIATE 'ALTER SEQUENCE seq_proveedores RESTART START WITH 4';
  EXECUTE IMMEDIATE 'ALTER SEQUENCE seq_clientes RESTART START WITH 7';

  COMMIT;
END;
/

-- ---------------------------------------------------------------------
-- 2) Productos (IDs 1..12) mediante pkg_inventario.sp_guardar_producto
-- ---------------------------------------------------------------------
DECLARE
  v_id_producto NUMBER;
BEGIN
  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'KB-001', UNISTR('Teclado mec\00E1nico RGB'), NULL,
    1, 1, 520, 899, 10, 80, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'MS-002', UNISTR('Mouse inal\00E1mbrico'), NULL,
    1, 1, 180, 329, 15, 100, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'AU-003', UNISTR('Aud\00EDfonos Bluetooth'), NULL,
    1, 2, 410, 749, 10, 60, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'MON-004', 'Monitor LED 24" Full HD', NULL,
    1, 2, 2350, 3899, 4, 20, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'SSD-005', 'SSD NVMe 1TB', NULL,
    2, 1, 1100, 1899, 8, 40, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'USB-006', 'Memoria USB 128GB', NULL,
    2, 3, 190, 349, 20, 120, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'HUB-007', 'Hub USB-C 7 puertos', NULL,
    3, 3, 280, 549, 10, 60, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'ROUT-008', 'Router Wi-Fi 6 AX1800', NULL,
    3, 2, 980, 1699, 5, 30, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'CAB-009', 'Cable HDMI 2.1 2m', NULL,
    3, 3, 95, 199, 25, 150, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'WEB-010', UNISTR('C\00E1mara web Full HD'), NULL,
    4, 1, 430, 799, 8, 50, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'LAP-011', 'Base refrigerante para laptop', NULL,
    4, 3, 210, 429, 10, 60, NULL);

  v_id_producto := NULL;
  pkg_inventario.sp_guardar_producto(v_id_producto, 'MOCH-012', 'Mochila antirrobo para laptop', NULL,
    4, 2, 480, 899, 6, 40, NULL);

  COMMIT;
END;
/

-- ---------------------------------------------------------------------
-- 3) Stock inicial mediante pkg_inventario.sp_crear_entrada
-- ---------------------------------------------------------------------
DECLARE
  PROCEDURE pr_entrada(p_sku IN VARCHAR2, p_cantidad IN NUMBER) IS
    v_id_producto NUMBER;
    v_id_movimiento NUMBER;
  BEGIN
    SELECT id_producto INTO v_id_producto FROM productos WHERE sku = p_sku;
    pkg_inventario.sp_crear_entrada(
      p_id_producto => v_id_producto,
      p_cantidad => p_cantidad,
      p_costo_unitario => NULL,
      p_motivo => 'Carga inicial de inventario',
      p_referencia => 'INV-INICIAL',
      p_id_movimiento => v_id_movimiento);
  END pr_entrada;
BEGIN
  pr_entrada('KB-001', 40);
  pr_entrada('MS-002', 60);
  pr_entrada('AU-003', 25);
  pr_entrada('MON-004', 3);
  pr_entrada('SSD-005', 30);
  pr_entrada('USB-006', 80);
  pr_entrada('HUB-007', 9);
  pr_entrada('ROUT-008', 4);
  pr_entrada('CAB-009', 100);
  pr_entrada('WEB-010', 18);
  pr_entrada('LAP-011', 22);
  pr_entrada('MOCH-012', 7);

  COMMIT;
END;
/

-- ---------------------------------------------------------------------
-- 4) Pedidos de ejemplo mediante pkg_pedidos
--    1 ENTREGADO, 2 ENVIADO, 3 PAGADO, 4 CONFIRMADO, 5 PENDIENTE,
--    6 CANCELADO (pago REEMBOLSADO)
-- ---------------------------------------------------------------------
DECLARE
  v_pedido NUMBER;

  FUNCTION fn_producto(p_sku IN VARCHAR2) RETURN NUMBER IS
    v_id NUMBER;
  BEGIN
    SELECT id_producto INTO v_id FROM productos WHERE sku = p_sku;
    RETURN v_id;
  END fn_producto;

  PROCEDURE pr_agregar(p_pedido IN NUMBER, p_sku IN VARCHAR2, p_cantidad IN NUMBER, p_descuento IN NUMBER DEFAULT 0) IS
    v_id_detalle NUMBER;
  BEGIN
    pkg_pedidos.sp_agregar_detalle(
      p_id_pedido => p_pedido,
      p_id_producto => fn_producto(p_sku),
      p_cantidad => p_cantidad,
      p_descuento_pct => p_descuento,
      p_id_detalle => v_id_detalle);
  END pr_agregar;

BEGIN
  -- Pedido 1: ENTREGADO
  pkg_pedidos.sp_crear_pedido(1, 'Pedido de oficina', v_pedido);
  pr_agregar(v_pedido, 'KB-001', 2, 0);
  pr_agregar(v_pedido, 'MS-002', 3, 5);
  pkg_pedidos.sp_confirmar_pedido(v_pedido);
  pkg_pedidos.sp_marcar_pagado(v_pedido, 'TARJETA', 'AUTH-1001');
  pkg_pedidos.sp_enviar_pedido(v_pedido);
  pkg_pedidos.sp_entregar_pedido(v_pedido);

  -- Pedido 2: ENVIADO
  pkg_pedidos.sp_crear_pedido(2, UNISTR('Equipo para dise\00F1o'), v_pedido);
  pr_agregar(v_pedido, 'SSD-005', 1, 0);
  pr_agregar(v_pedido, 'USB-006', 2, 0);
  pkg_pedidos.sp_confirmar_pedido(v_pedido);
  pkg_pedidos.sp_marcar_pagado(v_pedido, 'TRANSFERENCIA', 'SPEI-8842');
  pkg_pedidos.sp_enviar_pedido(v_pedido);

  -- Pedido 3: PAGADO
  pkg_pedidos.sp_crear_pedido(3, 'Compra para hogar', v_pedido);
  pr_agregar(v_pedido, 'MON-004', 1, 0);
  pr_agregar(v_pedido, 'CAB-009', 2, 0);
  pkg_pedidos.sp_confirmar_pedido(v_pedido);
  pkg_pedidos.sp_marcar_pagado(v_pedido, 'EFECTIVO', 'CAJA-045');

  -- Pedido 4: CONFIRMADO
  pkg_pedidos.sp_crear_pedido(4, 'Pedido parcial', v_pedido);
  pr_agregar(v_pedido, 'AU-003', 2, 0);
  pr_agregar(v_pedido, 'WEB-010', 1, 0);
  pkg_pedidos.sp_confirmar_pedido(v_pedido);

  -- Pedido 5: PENDIENTE (solo se crea)
  pkg_pedidos.sp_crear_pedido(5, UNISTR('Cotizaci\00F3n pendiente'), v_pedido);
  pr_agregar(v_pedido, 'HUB-007', 2, 0);
  pr_agregar(v_pedido, 'LAP-011', 1, 0);

  -- Pedido 6: CANCELADO con pago REEMBOLSADO
  pkg_pedidos.sp_crear_pedido(6, 'Pedido para sucursal', v_pedido);
  pr_agregar(v_pedido, 'ROUT-008', 1, 0);
  pr_agregar(v_pedido, 'MOCH-012', 1, 0);
  pkg_pedidos.sp_confirmar_pedido(v_pedido);
  pkg_pedidos.sp_marcar_pagado(v_pedido, 'TARJETA', 'AUTH-2002');
  pkg_pedidos.sp_cancelar_pedido(v_pedido, UNISTR('Cliente desisti\00F3 de la compra'));

  COMMIT;
END;
/
