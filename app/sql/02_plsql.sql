-- =====================================================================
-- 02_plsql.sql
-- Paquetes de logica de negocio:
--   PKG_INVENTARIO  (-20001 a -20099)
--   PKG_PEDIDOS     (-20100 a -20199)
--   PKG_REPORTES
-- Los procedimientos no hacen COMMIT ni ROLLBACK: el control de la
-- transaccion queda en el llamador.
-- =====================================================================

-- =====================================================================
-- PKG_INVENTARIO
-- =====================================================================
CREATE OR REPLACE PACKAGE pkg_inventario AS
  FUNCTION fn_disponible(p_id_producto IN NUMBER) RETURN NUMBER;
  FUNCTION fn_valor_inventario RETURN NUMBER;

  PROCEDURE sp_guardar_producto(
    p_id_producto IN OUT NUMBER,
    p_sku IN VARCHAR2,
    p_nombre IN VARCHAR2,
    p_descripcion IN VARCHAR2,
    p_id_categoria IN NUMBER,
    p_id_proveedor IN NUMBER,
    p_precio_compra IN NUMBER,
    p_precio_venta IN NUMBER,
    p_stock_minimo IN NUMBER,
    p_stock_maximo IN NUMBER,
    p_activo IN CHAR DEFAULT NULL);

  PROCEDURE sp_cambiar_estado_producto(p_id_producto IN NUMBER, p_activo IN CHAR);

  PROCEDURE sp_crear_entrada(
    p_id_producto IN NUMBER,
    p_cantidad IN NUMBER,
    p_costo_unitario IN NUMBER,
    p_motivo IN VARCHAR2,
    p_referencia IN VARCHAR2,
    p_id_movimiento OUT NUMBER);

  PROCEDURE sp_registrar_salida(
    p_id_producto IN NUMBER,
    p_cantidad IN NUMBER,
    p_motivo IN VARCHAR2,
    p_referencia IN VARCHAR2,
    p_id_movimiento OUT NUMBER);

  PROCEDURE sp_ajustar_stock(
    p_id_producto IN NUMBER,
    p_nuevo_stock IN NUMBER,
    p_motivo IN VARCHAR2,
    p_id_movimiento OUT NUMBER);

  PROCEDURE sp_reabastecer(
    p_id_producto IN NUMBER,
    p_cantidad IN NUMBER,
    p_motivo IN VARCHAR2 DEFAULT 'Reabastecimiento',
    p_id_movimiento OUT NUMBER);
END pkg_inventario;
/

CREATE OR REPLACE PACKAGE BODY pkg_inventario AS

  PROCEDURE pr_validar_longitud(p_valor IN VARCHAR2, p_max IN NUMBER, p_campo IN VARCHAR2) IS
  BEGIN
    IF p_valor IS NOT NULL AND LENGTH(p_valor) > p_max THEN
      RAISE_APPLICATION_ERROR(-20012, 'El campo ' || p_campo || ' no puede exceder ' || p_max || ' caracteres');
    END IF;
  END pr_validar_longitud;

  PROCEDURE pr_validar_cantidad(p_cantidad IN NUMBER) IS
  BEGIN
    IF p_cantidad IS NULL OR TRUNC(p_cantidad) <> p_cantidad OR p_cantidad <= 0 THEN
      RAISE_APPLICATION_ERROR(-20016, UNISTR('La cantidad debe ser un n\00FAmero entero mayor a 0'));
    END IF;
    IF p_cantidad > 9999999999 THEN
      RAISE_APPLICATION_ERROR(-20016, UNISTR('La cantidad excede el m\00E1ximo permitido'));
    END IF;
  END pr_validar_cantidad;

  PROCEDURE pr_validar_desactivacion(p_id_producto IN NUMBER, p_nombre IN VARCHAR2) IS
    v_count PLS_INTEGER;
  BEGIN
    SELECT COUNT(*)
      INTO v_count
      FROM detalle_pedido d
      JOIN pedidos pe ON pe.id_pedido = d.id_pedido
     WHERE d.id_producto = p_id_producto
       AND pe.estado IN ('PENDIENTE', 'CONFIRMADO', 'PAGADO');

    IF v_count > 0 THEN
      RAISE_APPLICATION_ERROR(-20013, 'No se puede desactivar el producto ' || p_nombre || ' porque tiene pedidos abiertos');
    END IF;

    SELECT COUNT(*)
      INTO v_count
      FROM productos
     WHERE id_producto = p_id_producto
       AND stock_reservado > 0;

    IF v_count > 0 THEN
      RAISE_APPLICATION_ERROR(-20014, 'No se puede desactivar el producto ' || p_nombre || ' porque tiene stock reservado');
    END IF;
  END pr_validar_desactivacion;

  FUNCTION fn_disponible(p_id_producto IN NUMBER) RETURN NUMBER IS
    v_stock_actual productos.stock_actual%TYPE;
    v_stock_reservado productos.stock_reservado%TYPE;
  BEGIN
    SELECT stock_actual, stock_reservado
      INTO v_stock_actual, v_stock_reservado
      FROM productos
     WHERE id_producto = p_id_producto;
    RETURN v_stock_actual - v_stock_reservado;
  EXCEPTION
    WHEN NO_DATA_FOUND THEN
      RAISE_APPLICATION_ERROR(-20001, 'El producto no existe');
  END fn_disponible;

  FUNCTION fn_valor_inventario RETURN NUMBER IS
    v_valor NUMBER;
  BEGIN
    SELECT NVL(ROUND(SUM(stock_actual * precio_compra), 2), 0)
      INTO v_valor
      FROM productos
     WHERE activo = 'S';
    RETURN v_valor;
  END fn_valor_inventario;

  PROCEDURE sp_guardar_producto(
    p_id_producto IN OUT NUMBER,
    p_sku IN VARCHAR2,
    p_nombre IN VARCHAR2,
    p_descripcion IN VARCHAR2,
    p_id_categoria IN NUMBER,
    p_id_proveedor IN NUMBER,
    p_precio_compra IN NUMBER,
    p_precio_venta IN NUMBER,
    p_stock_minimo IN NUMBER,
    p_stock_maximo IN NUMBER,
    p_activo IN CHAR DEFAULT NULL
  ) IS
    v_sku productos.sku%TYPE;
    v_nombre productos.nombre%TYPE;
    v_descripcion productos.descripcion%TYPE;
    v_precio_compra NUMBER;
    v_precio_venta NUMBER;
    v_stock_minimo NUMBER;
    v_activo CHAR(1);
    v_activo_actual productos.activo%TYPE;
    v_count PLS_INTEGER;
  BEGIN
    v_sku := UPPER(TRIM(p_sku));
    v_nombre := TRIM(p_nombre);
    v_descripcion := NULLIF(TRIM(p_descripcion), '');

    IF v_sku IS NULL THEN
      RAISE_APPLICATION_ERROR(-20002, 'El SKU es obligatorio');
    END IF;
    IF v_nombre IS NULL THEN
      RAISE_APPLICATION_ERROR(-20004, 'El nombre del producto es obligatorio');
    END IF;
    pr_validar_longitud(v_sku, 30, 'SKU');
    pr_validar_longitud(v_nombre, 120, 'nombre');
    pr_validar_longitud(v_descripcion, 400, UNISTR('descripci\00F3n'));

    IF p_id_categoria IS NULL THEN
      RAISE_APPLICATION_ERROR(-20005, UNISTR('La categor\00EDa es obligatoria'));
    END IF;
    SELECT COUNT(*) INTO v_count FROM categorias WHERE id_categoria = p_id_categoria;
    IF v_count = 0 THEN
      RAISE_APPLICATION_ERROR(-20005, UNISTR('La categor\00EDa indicada no existe'));
    END IF;

    IF p_id_proveedor IS NOT NULL THEN
      SELECT COUNT(*) INTO v_count FROM proveedores WHERE id_proveedor = p_id_proveedor;
      IF v_count = 0 THEN
        RAISE_APPLICATION_ERROR(-20006, 'El proveedor indicado no existe');
      END IF;
    END IF;

    v_precio_compra := NVL(p_precio_compra, 0);
    v_precio_venta := NVL(p_precio_venta, 0);
    IF v_precio_compra < 0 THEN
      RAISE_APPLICATION_ERROR(-20007, 'El precio de compra no puede ser negativo');
    END IF;
    IF v_precio_venta < 0 THEN
      RAISE_APPLICATION_ERROR(-20008, 'El precio de venta no puede ser negativo');
    END IF;

    v_stock_minimo := NVL(p_stock_minimo, 0);
    IF v_stock_minimo < 0 THEN
      RAISE_APPLICATION_ERROR(-20009, UNISTR('El stock m\00EDnimo no puede ser negativo'));
    END IF;
    IF p_stock_maximo IS NOT NULL AND p_stock_maximo < v_stock_minimo THEN
      RAISE_APPLICATION_ERROR(-20010, UNISTR('El stock m\00E1ximo debe ser mayor o igual al stock m\00EDnimo'));
    END IF;

    v_activo := NULL;
    IF p_activo IS NOT NULL THEN
      v_activo := UPPER(TRIM(p_activo));
      IF v_activo IS NULL OR v_activo NOT IN ('S', 'N') THEN
        RAISE_APPLICATION_ERROR(-20011, 'El estado del producto debe ser S o N');
      END IF;
    END IF;

    IF p_id_producto IS NULL THEN
      -- Alta: stock inicial siempre 0 / 0
      IF v_activo IS NULL THEN
        v_activo := 'S';
      END IF;
      SELECT seq_productos.NEXTVAL INTO p_id_producto FROM dual;
      BEGIN
        INSERT INTO productos (
          id_producto, sku, nombre, descripcion, id_categoria, id_proveedor,
          precio_compra, precio_venta, stock_actual, stock_reservado,
          stock_minimo, stock_maximo, activo, creado_en, actualizado_en
        ) VALUES (
          p_id_producto, v_sku, v_nombre, v_descripcion, p_id_categoria, p_id_proveedor,
          v_precio_compra, v_precio_venta, 0, 0,
          v_stock_minimo, p_stock_maximo, v_activo, SYSTIMESTAMP, SYSTIMESTAMP
        );
      EXCEPTION
        WHEN DUP_VAL_ON_INDEX THEN
          RAISE_APPLICATION_ERROR(-20003, 'Ya existe un producto con el SKU ' || v_sku);
      END;
    ELSE
      -- Edición: solo datos maestros; nunca toca stock_actual ni stock_reservado
      BEGIN
        SELECT activo INTO v_activo_actual
          FROM productos
         WHERE id_producto = p_id_producto
           FOR UPDATE;
      EXCEPTION
        WHEN NO_DATA_FOUND THEN
          RAISE_APPLICATION_ERROR(-20001, 'El producto no existe');
      END;

      IF v_activo IS NULL THEN
        v_activo := v_activo_actual;
      ELSIF v_activo = 'N' AND v_activo_actual = 'S' THEN
        pr_validar_desactivacion(p_id_producto, v_nombre);
      END IF;

      BEGIN
        UPDATE productos
           SET sku = v_sku,
               nombre = v_nombre,
               descripcion = v_descripcion,
               id_categoria = p_id_categoria,
               id_proveedor = p_id_proveedor,
               precio_compra = v_precio_compra,
               precio_venta = v_precio_venta,
               stock_minimo = v_stock_minimo,
               stock_maximo = p_stock_maximo,
               activo = v_activo,
               actualizado_en = SYSTIMESTAMP
         WHERE id_producto = p_id_producto;
      EXCEPTION
        WHEN DUP_VAL_ON_INDEX THEN
          RAISE_APPLICATION_ERROR(-20003, 'Ya existe un producto con el SKU ' || v_sku);
      END;
    END IF;
  END sp_guardar_producto;

  PROCEDURE sp_cambiar_estado_producto(p_id_producto IN NUMBER, p_activo IN CHAR) IS
    v_nombre productos.nombre%TYPE;
    v_activo_actual productos.activo%TYPE;
    v_activo CHAR(1);
  BEGIN
    v_activo := UPPER(TRIM(p_activo));
    IF v_activo IS NULL OR v_activo NOT IN ('S', 'N') THEN
      RAISE_APPLICATION_ERROR(-20011, 'El estado del producto debe ser S o N');
    END IF;

    BEGIN
      SELECT nombre, activo INTO v_nombre, v_activo_actual
        FROM productos
       WHERE id_producto = p_id_producto
         FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        RAISE_APPLICATION_ERROR(-20001, 'El producto no existe');
    END;

    IF v_activo = 'N' AND v_activo_actual = 'S' THEN
      pr_validar_desactivacion(p_id_producto, v_nombre);
    END IF;

    UPDATE productos
       SET activo = v_activo,
           actualizado_en = SYSTIMESTAMP
     WHERE id_producto = p_id_producto;
  END sp_cambiar_estado_producto;

  PROCEDURE sp_crear_entrada(
    p_id_producto IN NUMBER,
    p_cantidad IN NUMBER,
    p_costo_unitario IN NUMBER,
    p_motivo IN VARCHAR2,
    p_referencia IN VARCHAR2,
    p_id_movimiento OUT NUMBER
  ) IS
    v_nombre productos.nombre%TYPE;
    v_activo productos.activo%TYPE;
    v_precio_compra productos.precio_compra%TYPE;
    v_stock_anterior productos.stock_actual%TYPE;
    v_stock_nuevo NUMBER;
    v_costo NUMBER;
    v_motivo VARCHAR2(200);
    v_referencia VARCHAR2(80);
  BEGIN
    pr_validar_cantidad(p_cantidad);

    BEGIN
      SELECT nombre, activo, precio_compra, stock_actual
        INTO v_nombre, v_activo, v_precio_compra, v_stock_anterior
        FROM productos
       WHERE id_producto = p_id_producto
         FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        RAISE_APPLICATION_ERROR(-20001, 'El producto no existe');
    END;

    IF v_activo <> 'S' THEN
      RAISE_APPLICATION_ERROR(-20015, 'El producto ' || v_nombre || UNISTR(' est\00E1 inactivo y no admite entradas'));
    END IF;

    v_costo := NVL(p_costo_unitario, v_precio_compra);
    IF v_costo < 0 THEN
      RAISE_APPLICATION_ERROR(-20017, 'El costo unitario no puede ser negativo');
    END IF;

    IF v_stock_anterior + p_cantidad > 9999999999 THEN
      RAISE_APPLICATION_ERROR(-20016, UNISTR('La cantidad excede el m\00E1ximo de stock permitido'));
    END IF;

    v_motivo := NVL(NULLIF(TRIM(p_motivo), ''), 'Entrada de inventario');
    v_referencia := NULLIF(TRIM(p_referencia), '');
    pr_validar_longitud(v_motivo, 200, 'motivo');
    pr_validar_longitud(v_referencia, 80, 'referencia');

    v_stock_nuevo := v_stock_anterior + p_cantidad;

    UPDATE productos
       SET stock_actual = v_stock_nuevo,
           actualizado_en = SYSTIMESTAMP
     WHERE id_producto = p_id_producto;

    SELECT seq_movimientos.NEXTVAL INTO p_id_movimiento FROM dual;

    INSERT INTO inventario_movimientos (
      id_movimiento, id_producto, tipo, cantidad, stock_anterior, stock_nuevo,
      costo_unitario, id_pedido, motivo, referencia, usuario, fecha
    ) VALUES (
      p_id_movimiento, p_id_producto, 'ENTRADA', p_cantidad, v_stock_anterior, v_stock_nuevo,
      v_costo, NULL, v_motivo, v_referencia, SYS_CONTEXT('USERENV', 'CURRENT_USER'), SYSTIMESTAMP
    );
  END sp_crear_entrada;

  PROCEDURE sp_registrar_salida(
    p_id_producto IN NUMBER,
    p_cantidad IN NUMBER,
    p_motivo IN VARCHAR2,
    p_referencia IN VARCHAR2,
    p_id_movimiento OUT NUMBER
  ) IS
    v_nombre productos.nombre%TYPE;
    v_activo productos.activo%TYPE;
    v_precio_compra productos.precio_compra%TYPE;
    v_stock_actual productos.stock_actual%TYPE;
    v_stock_reservado productos.stock_reservado%TYPE;
    v_disponible NUMBER;
    v_stock_nuevo NUMBER;
    v_motivo VARCHAR2(200);
    v_referencia VARCHAR2(80);
  BEGIN
    pr_validar_cantidad(p_cantidad);

    BEGIN
      SELECT nombre, activo, precio_compra, stock_actual, stock_reservado
        INTO v_nombre, v_activo, v_precio_compra, v_stock_actual, v_stock_reservado
        FROM productos
       WHERE id_producto = p_id_producto
         FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        RAISE_APPLICATION_ERROR(-20001, 'El producto no existe');
    END;

    IF v_activo <> 'S' THEN
      RAISE_APPLICATION_ERROR(-20018, 'El producto ' || v_nombre || UNISTR(' est\00E1 inactivo y no admite salidas'));
    END IF;

    v_disponible := v_stock_actual - v_stock_reservado;
    IF p_cantidad > v_disponible THEN
      RAISE_APPLICATION_ERROR(-20019, 'Stock disponible insuficiente para ' || v_nombre || ': disponible ' || TO_CHAR(v_disponible) || ', solicitado ' || TO_CHAR(p_cantidad));
    END IF;

    v_motivo := NVL(NULLIF(TRIM(p_motivo), ''), 'Salida de inventario');
    v_referencia := NULLIF(TRIM(p_referencia), '');
    pr_validar_longitud(v_motivo, 200, 'motivo');
    pr_validar_longitud(v_referencia, 80, 'referencia');

    v_stock_nuevo := v_stock_actual - p_cantidad;

    UPDATE productos
       SET stock_actual = v_stock_nuevo,
           actualizado_en = SYSTIMESTAMP
     WHERE id_producto = p_id_producto;

    SELECT seq_movimientos.NEXTVAL INTO p_id_movimiento FROM dual;

    INSERT INTO inventario_movimientos (
      id_movimiento, id_producto, tipo, cantidad, stock_anterior, stock_nuevo,
      costo_unitario, id_pedido, motivo, referencia, usuario, fecha
    ) VALUES (
      p_id_movimiento, p_id_producto, 'SALIDA', p_cantidad, v_stock_actual, v_stock_nuevo,
      v_precio_compra, NULL, v_motivo, v_referencia, SYS_CONTEXT('USERENV', 'CURRENT_USER'), SYSTIMESTAMP
    );
  END sp_registrar_salida;

  PROCEDURE sp_ajustar_stock(
    p_id_producto IN NUMBER,
    p_nuevo_stock IN NUMBER,
    p_motivo IN VARCHAR2,
    p_id_movimiento OUT NUMBER
  ) IS
    v_nombre productos.nombre%TYPE;
    v_precio_compra productos.precio_compra%TYPE;
    v_stock_actual productos.stock_actual%TYPE;
    v_stock_reservado productos.stock_reservado%TYPE;
    v_delta NUMBER;
    v_tipo VARCHAR2(15);
    v_cantidad NUMBER;
    v_motivo VARCHAR2(200);
  BEGIN
    IF p_nuevo_stock IS NULL OR TRUNC(p_nuevo_stock) <> p_nuevo_stock OR p_nuevo_stock < 0 THEN
      RAISE_APPLICATION_ERROR(-20020, UNISTR('El nuevo stock debe ser un n\00FAmero entero mayor o igual a 0'));
    END IF;
    IF p_nuevo_stock > 9999999999 THEN
      RAISE_APPLICATION_ERROR(-20020, UNISTR('El nuevo stock excede el m\00E1ximo permitido'));
    END IF;

    BEGIN
      SELECT nombre, precio_compra, stock_actual, stock_reservado
        INTO v_nombre, v_precio_compra, v_stock_actual, v_stock_reservado
        FROM productos
       WHERE id_producto = p_id_producto
         FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        RAISE_APPLICATION_ERROR(-20001, 'El producto no existe');
    END;

    IF p_nuevo_stock = v_stock_actual THEN
      RAISE_APPLICATION_ERROR(-20021, 'El stock ya es ' || TO_CHAR(v_stock_actual));
    END IF;
    IF p_nuevo_stock < v_stock_reservado THEN
      RAISE_APPLICATION_ERROR(-20022, 'El nuevo stock (' || TO_CHAR(p_nuevo_stock) || ') no puede ser menor al stock reservado (' || TO_CHAR(v_stock_reservado) || ')');
    END IF;

    v_delta := p_nuevo_stock - v_stock_actual;
    IF v_delta > 0 THEN
      v_tipo := 'AJUSTE_POS';
      v_cantidad := v_delta;
    ELSE
      v_tipo := 'AJUSTE_NEG';
      v_cantidad := -v_delta;
    END IF;

    v_motivo := NVL(NULLIF(TRIM(p_motivo), ''), 'Ajuste de inventario');
    pr_validar_longitud(v_motivo, 200, 'motivo');

    UPDATE productos
       SET stock_actual = p_nuevo_stock,
           actualizado_en = SYSTIMESTAMP
     WHERE id_producto = p_id_producto;

    SELECT seq_movimientos.NEXTVAL INTO p_id_movimiento FROM dual;

    INSERT INTO inventario_movimientos (
      id_movimiento, id_producto, tipo, cantidad, stock_anterior, stock_nuevo,
      costo_unitario, id_pedido, motivo, referencia, usuario, fecha
    ) VALUES (
      p_id_movimiento, p_id_producto, v_tipo, v_cantidad, v_stock_actual, p_nuevo_stock,
      v_precio_compra, NULL, v_motivo, NULL, SYS_CONTEXT('USERENV', 'CURRENT_USER'), SYSTIMESTAMP
    );
  END sp_ajustar_stock;

  PROCEDURE sp_reabastecer(
    p_id_producto IN NUMBER,
    p_cantidad IN NUMBER,
    p_motivo IN VARCHAR2 DEFAULT 'Reabastecimiento',
    p_id_movimiento OUT NUMBER
  ) IS
    v_motivo VARCHAR2(200);
  BEGIN
    v_motivo := NVL(NULLIF(TRIM(p_motivo), ''), 'Reabastecimiento');
    sp_crear_entrada(
      p_id_producto => p_id_producto,
      p_cantidad => p_cantidad,
      p_costo_unitario => NULL,
      p_motivo => v_motivo,
      p_referencia => NULL,
      p_id_movimiento => p_id_movimiento
    );
  END sp_reabastecer;

END pkg_inventario;
/

-- =====================================================================
-- PKG_PEDIDOS
-- =====================================================================
CREATE OR REPLACE PACKAGE pkg_pedidos AS
  PROCEDURE sp_crear_pedido(p_id_cliente IN NUMBER, p_notas IN VARCHAR2, p_id_pedido OUT NUMBER);

  PROCEDURE sp_agregar_detalle(
    p_id_pedido IN NUMBER,
    p_id_producto IN NUMBER,
    p_cantidad IN NUMBER,
    p_descuento_pct IN NUMBER,
    p_id_detalle OUT NUMBER);

  PROCEDURE sp_actualizar_detalle(
    p_id_pedido IN NUMBER,
    p_id_detalle IN NUMBER,
    p_cantidad IN NUMBER,
    p_descuento_pct IN NUMBER);

  PROCEDURE sp_eliminar_detalle(p_id_pedido IN NUMBER, p_id_detalle IN NUMBER);
  PROCEDURE sp_confirmar_pedido(p_id_pedido IN NUMBER);
  PROCEDURE sp_marcar_pagado(p_id_pedido IN NUMBER, p_metodo IN VARCHAR2, p_referencia IN VARCHAR2);
  PROCEDURE sp_enviar_pedido(p_id_pedido IN NUMBER);
  PROCEDURE sp_entregar_pedido(p_id_pedido IN NUMBER);
  PROCEDURE sp_cancelar_pedido(p_id_pedido IN NUMBER, p_motivo IN VARCHAR2);
  FUNCTION fn_total_pedido(p_id_pedido IN NUMBER) RETURN NUMBER;
  FUNCTION fn_estado_pedido(p_id_pedido IN NUMBER) RETURN VARCHAR2;
END pkg_pedidos;
/

CREATE OR REPLACE PACKAGE BODY pkg_pedidos AS

  PROCEDURE pr_validar_longitud(p_valor IN VARCHAR2, p_max IN NUMBER, p_campo IN VARCHAR2) IS
  BEGIN
    IF p_valor IS NOT NULL AND LENGTH(p_valor) > p_max THEN
      RAISE_APPLICATION_ERROR(-20121, 'El campo ' || p_campo || ' no puede exceder ' || p_max || ' caracteres');
    END IF;
  END pr_validar_longitud;

  PROCEDURE pr_validar_cantidad(p_cantidad IN NUMBER) IS
  BEGIN
    IF p_cantidad IS NULL OR TRUNC(p_cantidad) <> p_cantidad OR p_cantidad <= 0 THEN
      RAISE_APPLICATION_ERROR(-20106, UNISTR('La cantidad debe ser un n\00FAmero entero mayor a 0'));
    END IF;
    IF p_cantidad > 9999999999 THEN
      RAISE_APPLICATION_ERROR(-20106, UNISTR('La cantidad excede el m\00E1ximo permitido'));
    END IF;
  END pr_validar_cantidad;

  PROCEDURE pr_validar_descuento(p_descuento_pct IN NUMBER) IS
  BEGIN
    IF p_descuento_pct < 0 OR p_descuento_pct > 100 THEN
      RAISE_APPLICATION_ERROR(-20107, 'El descuento debe estar entre 0 y 100');
    END IF;
  END pr_validar_descuento;

  PROCEDURE pr_bloquear_pedido(p_id_pedido IN NUMBER, p_estado OUT pedidos.estado%TYPE) IS
  BEGIN
    SELECT estado
      INTO p_estado
      FROM pedidos
     WHERE id_pedido = p_id_pedido
       FOR UPDATE;
  EXCEPTION
    WHEN NO_DATA_FOUND THEN
      RAISE_APPLICATION_ERROR(-20100, 'El pedido no existe');
  END pr_bloquear_pedido;

  PROCEDURE pr_recalcular_totales(p_id_pedido IN NUMBER) IS
    v_subtotal NUMBER(14,2);
    v_impuesto NUMBER(14,2);
    v_total NUMBER(14,2);
  BEGIN
    SELECT NVL(ROUND(SUM(subtotal), 2), 0)
      INTO v_subtotal
      FROM detalle_pedido
     WHERE id_pedido = p_id_pedido;

    v_impuesto := ROUND(v_subtotal * 0.16, 2);
    v_total := v_subtotal + v_impuesto;

    UPDATE pedidos
       SET subtotal = v_subtotal,
           impuesto = v_impuesto,
           total = v_total,
           actualizado_en = SYSTIMESTAMP
     WHERE id_pedido = p_id_pedido;
  END pr_recalcular_totales;

  FUNCTION fn_total_pedido(p_id_pedido IN NUMBER) RETURN NUMBER IS
    v_total pedidos.total%TYPE;
  BEGIN
    SELECT total INTO v_total FROM pedidos WHERE id_pedido = p_id_pedido;
    RETURN v_total;
  EXCEPTION
    WHEN NO_DATA_FOUND THEN
      RAISE_APPLICATION_ERROR(-20100, 'El pedido no existe');
  END fn_total_pedido;

  FUNCTION fn_estado_pedido(p_id_pedido IN NUMBER) RETURN VARCHAR2 IS
    v_estado pedidos.estado%TYPE;
  BEGIN
    SELECT estado INTO v_estado FROM pedidos WHERE id_pedido = p_id_pedido;
    RETURN v_estado;
  EXCEPTION
    WHEN NO_DATA_FOUND THEN
      RAISE_APPLICATION_ERROR(-20100, 'El pedido no existe');
  END fn_estado_pedido;

  PROCEDURE sp_crear_pedido(p_id_cliente IN NUMBER, p_notas IN VARCHAR2, p_id_pedido OUT NUMBER) IS
    v_nombre clientes.nombre%TYPE;
    v_activo clientes.activo%TYPE;
    v_notas pedidos.notas%TYPE;
  BEGIN
    BEGIN
      SELECT nombre, activo INTO v_nombre, v_activo
        FROM clientes
       WHERE id_cliente = p_id_cliente;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        RAISE_APPLICATION_ERROR(-20102, 'El cliente no existe');
    END;

    IF v_activo <> 'S' THEN
      RAISE_APPLICATION_ERROR(-20103, 'El cliente ' || v_nombre || UNISTR(' est\00E1 inactivo'));
    END IF;

    v_notas := NULLIF(TRIM(p_notas), '');
    pr_validar_longitud(v_notas, 400, 'notas');

    SELECT seq_pedidos.NEXTVAL INTO p_id_pedido FROM dual;

    INSERT INTO pedidos (
      id_pedido, id_cliente, fecha_pedido, estado, subtotal, impuesto, total,
      notas, motivo_cancelacion, creado_por, actualizado_en
    ) VALUES (
      p_id_pedido, p_id_cliente, SYSTIMESTAMP, 'PENDIENTE', 0, 0, 0,
      v_notas, NULL, SYS_CONTEXT('USERENV', 'CURRENT_USER'), SYSTIMESTAMP
    );
  END sp_crear_pedido;

  PROCEDURE sp_agregar_detalle(
    p_id_pedido IN NUMBER,
    p_id_producto IN NUMBER,
    p_cantidad IN NUMBER,
    p_descuento_pct IN NUMBER,
    p_id_detalle OUT NUMBER
  ) IS
    v_estado pedidos.estado%TYPE;
    v_prod_nombre productos.nombre%TYPE;
    v_prod_activo productos.activo%TYPE;
    v_precio_venta productos.precio_venta%TYPE;
    v_descuento NUMBER;
    v_id_existente NUMBER;
    v_cant_existente NUMBER;
    v_precio_unitario NUMBER;
    v_subtotal NUMBER(14,2);
  BEGIN
    pr_bloquear_pedido(p_id_pedido, v_estado);
    IF v_estado <> 'PENDIENTE' THEN
      RAISE_APPLICATION_ERROR(-20101, 'Solo se pueden modificar pedidos en estado PENDIENTE (estado actual: ' || v_estado || ')');
    END IF;

    BEGIN
      SELECT nombre, activo, precio_venta
        INTO v_prod_nombre, v_prod_activo, v_precio_venta
        FROM productos
       WHERE id_producto = p_id_producto
         FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        RAISE_APPLICATION_ERROR(-20104, 'El producto no existe');
    END;

    IF v_prod_activo <> 'S' THEN
      RAISE_APPLICATION_ERROR(-20105, 'El producto ' || v_prod_nombre || UNISTR(' est\00E1 inactivo'));
    END IF;

    pr_validar_cantidad(p_cantidad);
    v_descuento := NVL(p_descuento_pct, 0);
    pr_validar_descuento(v_descuento);

    BEGIN
      SELECT id_detalle, cantidad, precio_unitario
        INTO v_id_existente, v_cant_existente, v_precio_unitario
        FROM detalle_pedido
       WHERE id_pedido = p_id_pedido
         AND id_producto = p_id_producto
         FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        v_id_existente := NULL;
    END;

    IF v_id_existente IS NOT NULL THEN
      IF v_cant_existente + p_cantidad > 9999999999 THEN
        RAISE_APPLICATION_ERROR(-20106, UNISTR('La cantidad excede el m\00E1ximo permitido'));
      END IF;
      v_subtotal := ROUND((v_cant_existente + p_cantidad) * v_precio_unitario * (1 - v_descuento / 100), 2);
      UPDATE detalle_pedido
         SET cantidad = v_cant_existente + p_cantidad,
             descuento_pct = v_descuento,
             subtotal = v_subtotal
       WHERE id_detalle = v_id_existente;
      p_id_detalle := v_id_existente;
    ELSE
      SELECT seq_detalle_pedido.NEXTVAL INTO p_id_detalle FROM dual;
      v_subtotal := ROUND(p_cantidad * v_precio_venta * (1 - v_descuento / 100), 2);
      INSERT INTO detalle_pedido (
        id_detalle, id_pedido, id_producto, cantidad, precio_unitario, descuento_pct, subtotal
      ) VALUES (
        p_id_detalle, p_id_pedido, p_id_producto, p_cantidad, v_precio_venta, v_descuento, v_subtotal
      );
    END IF;

    pr_recalcular_totales(p_id_pedido);
  END sp_agregar_detalle;

  PROCEDURE sp_actualizar_detalle(
    p_id_pedido IN NUMBER,
    p_id_detalle IN NUMBER,
    p_cantidad IN NUMBER,
    p_descuento_pct IN NUMBER
  ) IS
    v_estado pedidos.estado%TYPE;
    v_precio_unitario NUMBER;
    v_descuento NUMBER;
    v_subtotal NUMBER(14,2);
  BEGIN
    pr_bloquear_pedido(p_id_pedido, v_estado);
    IF v_estado <> 'PENDIENTE' THEN
      RAISE_APPLICATION_ERROR(-20101, 'Solo se pueden modificar pedidos en estado PENDIENTE (estado actual: ' || v_estado || ')');
    END IF;

    pr_validar_cantidad(p_cantidad);
    v_descuento := NVL(p_descuento_pct, 0);
    pr_validar_descuento(v_descuento);

    BEGIN
      SELECT precio_unitario
        INTO v_precio_unitario
        FROM detalle_pedido
       WHERE id_detalle = p_id_detalle
         AND id_pedido = p_id_pedido
         FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        RAISE_APPLICATION_ERROR(-20108, UNISTR('La l\00EDnea del pedido no existe'));
    END;

    v_subtotal := ROUND(p_cantidad * v_precio_unitario * (1 - v_descuento / 100), 2);

    UPDATE detalle_pedido
       SET cantidad = p_cantidad,
           descuento_pct = v_descuento,
           subtotal = v_subtotal
     WHERE id_detalle = p_id_detalle;

    pr_recalcular_totales(p_id_pedido);
  END sp_actualizar_detalle;

  PROCEDURE sp_eliminar_detalle(p_id_pedido IN NUMBER, p_id_detalle IN NUMBER) IS
    v_estado pedidos.estado%TYPE;
  BEGIN
    pr_bloquear_pedido(p_id_pedido, v_estado);
    IF v_estado <> 'PENDIENTE' THEN
      RAISE_APPLICATION_ERROR(-20101, 'Solo se pueden modificar pedidos en estado PENDIENTE (estado actual: ' || v_estado || ')');
    END IF;

    DELETE FROM detalle_pedido
     WHERE id_detalle = p_id_detalle
       AND id_pedido = p_id_pedido;

    IF SQL%ROWCOUNT = 0 THEN
      RAISE_APPLICATION_ERROR(-20108, UNISTR('La l\00EDnea del pedido no existe'));
    END IF;

    pr_recalcular_totales(p_id_pedido);
  END sp_eliminar_detalle;

  PROCEDURE sp_confirmar_pedido(p_id_pedido IN NUMBER) IS
    v_estado pedidos.estado%TYPE;
    v_lineas PLS_INTEGER;
    v_nombre productos.nombre%TYPE;
    v_stock_actual productos.stock_actual%TYPE;
    v_stock_reservado productos.stock_reservado%TYPE;
    v_disponible NUMBER;
  BEGIN
    pr_bloquear_pedido(p_id_pedido, v_estado);
    IF v_estado <> 'PENDIENTE' THEN
      RAISE_APPLICATION_ERROR(-20109, 'Solo se pueden confirmar pedidos en estado PENDIENTE (estado actual: ' || v_estado || ')');
    END IF;

    SELECT COUNT(*) INTO v_lineas FROM detalle_pedido WHERE id_pedido = p_id_pedido;
    IF v_lineas = 0 THEN
      RAISE_APPLICATION_ERROR(-20110, UNISTR('El pedido no tiene l\00EDneas para confirmar'));
    END IF;

    FOR r IN (
      SELECT id_producto, cantidad
        FROM detalle_pedido
       WHERE id_pedido = p_id_pedido
       ORDER BY id_producto
    ) LOOP
      BEGIN
        SELECT nombre, stock_actual, stock_reservado
          INTO v_nombre, v_stock_actual, v_stock_reservado
          FROM productos
         WHERE id_producto = r.id_producto
           FOR UPDATE;
      EXCEPTION
        WHEN NO_DATA_FOUND THEN
          RAISE_APPLICATION_ERROR(-20104, 'El producto del pedido ya no existe');
      END;

      v_disponible := v_stock_actual - v_stock_reservado;
      IF r.cantidad > v_disponible THEN
        RAISE_APPLICATION_ERROR(-20111, 'Stock insuficiente para ' || v_nombre || ': disponible ' || TO_CHAR(v_disponible) || ', requerido ' || TO_CHAR(r.cantidad));
      END IF;

      UPDATE productos
         SET stock_reservado = v_stock_reservado + r.cantidad,
             actualizado_en = SYSTIMESTAMP
       WHERE id_producto = r.id_producto;
    END LOOP;

    UPDATE pedidos
       SET estado = 'CONFIRMADO',
           fecha_confirmacion = SYSTIMESTAMP,
           actualizado_en = SYSTIMESTAMP
     WHERE id_pedido = p_id_pedido;
  END sp_confirmar_pedido;

  PROCEDURE sp_marcar_pagado(p_id_pedido IN NUMBER, p_metodo IN VARCHAR2, p_referencia IN VARCHAR2) IS
    v_estado pedidos.estado%TYPE;
    v_total pedidos.total%TYPE;
    v_metodo VARCHAR2(20);
    v_referencia VARCHAR2(80);
    v_id_pago NUMBER;
  BEGIN
    pr_bloquear_pedido(p_id_pedido, v_estado);
    SELECT total INTO v_total FROM pedidos WHERE id_pedido = p_id_pedido;

    IF v_estado <> 'CONFIRMADO' THEN
      RAISE_APPLICATION_ERROR(-20112, 'Solo se pueden pagar pedidos en estado CONFIRMADO (estado actual: ' || v_estado || ')');
    END IF;

    v_metodo := UPPER(TRIM(p_metodo));
    IF v_metodo IS NULL OR v_metodo NOT IN ('EFECTIVO', 'TARJETA', 'TRANSFERENCIA') THEN
      RAISE_APPLICATION_ERROR(-20113, UNISTR('El m\00E9todo de pago debe ser EFECTIVO, TARJETA o TRANSFERENCIA'));
    END IF;

    v_referencia := NULLIF(TRIM(p_referencia), '');
    pr_validar_longitud(v_referencia, 80, 'referencia');

    SELECT seq_pagos.NEXTVAL INTO v_id_pago FROM dual;
    BEGIN
      INSERT INTO pagos (id_pago, id_pedido, fecha_pago, monto, metodo, referencia, estado)
      VALUES (v_id_pago, p_id_pedido, SYSTIMESTAMP, v_total, v_metodo, v_referencia, 'APLICADO');
    EXCEPTION
      WHEN DUP_VAL_ON_INDEX THEN
        RAISE_APPLICATION_ERROR(-20122, 'El pedido ya tiene un pago registrado');
    END;

    UPDATE pedidos
       SET estado = 'PAGADO',
           fecha_pago = SYSTIMESTAMP,
           actualizado_en = SYSTIMESTAMP
     WHERE id_pedido = p_id_pedido;
  END sp_marcar_pagado;

  PROCEDURE sp_enviar_pedido(p_id_pedido IN NUMBER) IS
    v_estado pedidos.estado%TYPE;
    v_nombre productos.nombre%TYPE;
    v_stock_actual productos.stock_actual%TYPE;
    v_stock_reservado productos.stock_reservado%TYPE;
    v_precio_compra productos.precio_compra%TYPE;
    v_stock_nuevo NUMBER;
    v_reservado_nuevo NUMBER;
    v_id_movimiento NUMBER;
  BEGIN
    pr_bloquear_pedido(p_id_pedido, v_estado);
    IF v_estado <> 'PAGADO' THEN
      RAISE_APPLICATION_ERROR(-20114, 'Solo se pueden enviar pedidos en estado PAGADO (estado actual: ' || v_estado || ')');
    END IF;

    FOR r IN (
      SELECT id_producto, cantidad
        FROM detalle_pedido
       WHERE id_pedido = p_id_pedido
       ORDER BY id_producto
    ) LOOP
      BEGIN
        SELECT nombre, stock_actual, stock_reservado, precio_compra
          INTO v_nombre, v_stock_actual, v_stock_reservado, v_precio_compra
          FROM productos
         WHERE id_producto = r.id_producto
           FOR UPDATE;
      EXCEPTION
        WHEN NO_DATA_FOUND THEN
          RAISE_APPLICATION_ERROR(-20104, 'El producto del pedido ya no existe');
      END;

      IF v_stock_actual < r.cantidad THEN
        RAISE_APPLICATION_ERROR(-20115, UNISTR('Stock f\00EDsico insuficiente para ') || v_nombre || ': disponible ' || TO_CHAR(v_stock_actual) || ', requerido ' || TO_CHAR(r.cantidad));
      END IF;
      IF v_stock_reservado < r.cantidad THEN
        RAISE_APPLICATION_ERROR(-20116, 'Stock reservado insuficiente para ' || v_nombre || ': reservado ' || TO_CHAR(v_stock_reservado) || ', requerido ' || TO_CHAR(r.cantidad));
      END IF;

      v_stock_nuevo := v_stock_actual - r.cantidad;
      v_reservado_nuevo := v_stock_reservado - r.cantidad;

      UPDATE productos
         SET stock_actual = v_stock_nuevo,
             stock_reservado = v_reservado_nuevo,
             actualizado_en = SYSTIMESTAMP
       WHERE id_producto = r.id_producto;

      SELECT seq_movimientos.NEXTVAL INTO v_id_movimiento FROM dual;

      INSERT INTO inventario_movimientos (
        id_movimiento, id_producto, tipo, cantidad, stock_anterior, stock_nuevo,
        costo_unitario, id_pedido, motivo, referencia, usuario, fecha
      ) VALUES (
        v_id_movimiento, r.id_producto, 'SALIDA', r.cantidad, v_stock_actual, v_stock_nuevo,
        v_precio_compra, p_id_pedido, UNISTR('Env\00EDo pedido #') || TO_CHAR(p_id_pedido), 'PED-' || TO_CHAR(p_id_pedido),
        SYS_CONTEXT('USERENV', 'CURRENT_USER'), SYSTIMESTAMP
      );
    END LOOP;

    UPDATE pedidos
       SET estado = 'ENVIADO',
           fecha_envio = SYSTIMESTAMP,
           actualizado_en = SYSTIMESTAMP
     WHERE id_pedido = p_id_pedido;
  END sp_enviar_pedido;

  PROCEDURE sp_entregar_pedido(p_id_pedido IN NUMBER) IS
    v_estado pedidos.estado%TYPE;
  BEGIN
    pr_bloquear_pedido(p_id_pedido, v_estado);
    IF v_estado <> 'ENVIADO' THEN
      RAISE_APPLICATION_ERROR(-20117, 'Solo se pueden entregar pedidos en estado ENVIADO (estado actual: ' || v_estado || ')');
    END IF;

    UPDATE pedidos
       SET estado = 'ENTREGADO',
           fecha_entrega = SYSTIMESTAMP,
           actualizado_en = SYSTIMESTAMP
     WHERE id_pedido = p_id_pedido;
  END sp_entregar_pedido;

  PROCEDURE sp_cancelar_pedido(p_id_pedido IN NUMBER, p_motivo IN VARCHAR2) IS
    v_estado pedidos.estado%TYPE;
    v_motivo pedidos.motivo_cancelacion%TYPE;
    v_stock_reservado productos.stock_reservado%TYPE;
    v_reservado_nuevo NUMBER;
  BEGIN
    pr_bloquear_pedido(p_id_pedido, v_estado);

    v_motivo := TRIM(p_motivo);
    IF v_motivo IS NULL THEN
      RAISE_APPLICATION_ERROR(-20118, UNISTR('Indica el motivo de cancelaci\00F3n'));
    END IF;
    pr_validar_longitud(v_motivo, 300, UNISTR('motivo de cancelaci\00F3n'));

    IF v_estado = 'CANCELADO' THEN
      RAISE_APPLICATION_ERROR(-20120, UNISTR('El pedido ya est\00E1 cancelado'));
    END IF;
    IF v_estado IN ('ENVIADO', 'ENTREGADO') THEN
      RAISE_APPLICATION_ERROR(-20119, 'No se puede cancelar un pedido en estado ' || v_estado);
    END IF;
    IF v_estado NOT IN ('PENDIENTE', 'CONFIRMADO', 'PAGADO') THEN
      RAISE_APPLICATION_ERROR(-20119, 'No se puede cancelar un pedido en estado ' || v_estado);
    END IF;

    IF v_estado IN ('CONFIRMADO', 'PAGADO') THEN
      FOR r IN (
        SELECT id_producto, cantidad
          FROM detalle_pedido
         WHERE id_pedido = p_id_pedido
         ORDER BY id_producto
      ) LOOP
        BEGIN
          SELECT stock_reservado
            INTO v_stock_reservado
            FROM productos
           WHERE id_producto = r.id_producto
             FOR UPDATE;
        EXCEPTION
          WHEN NO_DATA_FOUND THEN
            RAISE_APPLICATION_ERROR(-20104, 'El producto del pedido ya no existe');
        END;

        v_reservado_nuevo := GREATEST(v_stock_reservado - r.cantidad, 0);
        UPDATE productos
           SET stock_reservado = v_reservado_nuevo,
               actualizado_en = SYSTIMESTAMP
         WHERE id_producto = r.id_producto;
      END LOOP;

      IF v_estado = 'PAGADO' THEN
        UPDATE pagos
           SET estado = 'REEMBOLSADO'
         WHERE id_pedido = p_id_pedido;
      END IF;
    END IF;

    UPDATE pedidos
       SET estado = 'CANCELADO',
           motivo_cancelacion = v_motivo,
           actualizado_en = SYSTIMESTAMP
     WHERE id_pedido = p_id_pedido;
  END sp_cancelar_pedido;

END pkg_pedidos;
/

-- =====================================================================
-- PKG_REPORTES
-- =====================================================================
CREATE OR REPLACE PACKAGE pkg_reportes AS
  PROCEDURE sp_ventas_por_producto(
    p_desde IN DATE,
    p_hasta IN DATE,
    p_cursor OUT SYS_REFCURSOR);

  PROCEDURE sp_pedidos_por_estado(p_cursor OUT SYS_REFCURSOR);
  PROCEDURE sp_inventario_por_categoria(p_cursor OUT SYS_REFCURSOR);
  FUNCTION fn_valor_inventario RETURN NUMBER;
END pkg_reportes;
/

CREATE OR REPLACE PACKAGE BODY pkg_reportes AS

  PROCEDURE sp_ventas_por_producto(
    p_desde IN DATE,
    p_hasta IN DATE,
    p_cursor OUT SYS_REFCURSOR
  ) IS
  BEGIN
    OPEN p_cursor FOR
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
         AND (p_desde IS NULL OR pe.fecha_envio >= p_desde)
         AND (p_hasta IS NULL OR pe.fecha_envio < p_hasta + 1)
       GROUP BY p.id_producto, p.sku, p.nombre, c.nombre
       ORDER BY ingresos DESC, producto;
  END sp_ventas_por_producto;

  -- Se usa SQL dinamico sin binds porque las vistas se crean en 03_vistas.sql,
  -- despues de este paquete. El texto es constante y no contiene datos externos.
  PROCEDURE sp_pedidos_por_estado(p_cursor OUT SYS_REFCURSOR) IS
  BEGIN
    OPEN p_cursor FOR
      'SELECT estado, cantidad, monto_total FROM v_pedidos_por_estado ORDER BY CASE estado ' ||
      'WHEN ''PENDIENTE'' THEN 1 WHEN ''CONFIRMADO'' THEN 2 WHEN ''PAGADO'' THEN 3 ' ||
      'WHEN ''ENVIADO'' THEN 4 WHEN ''ENTREGADO'' THEN 5 WHEN ''CANCELADO'' THEN 6 ELSE 7 END';
  END sp_pedidos_por_estado;

  PROCEDURE sp_inventario_por_categoria(p_cursor OUT SYS_REFCURSOR) IS
  BEGIN
    OPEN p_cursor FOR
      'SELECT id_categoria, categoria, productos, unidades, valor_compra, valor_venta ' ||
      'FROM v_inventario_por_categoria ORDER BY categoria';
  END sp_inventario_por_categoria;

  FUNCTION fn_valor_inventario RETURN NUMBER IS
    v_valor NUMBER;
  BEGIN
    SELECT NVL(ROUND(SUM(stock_actual * precio_compra), 2), 0)
      INTO v_valor
      FROM productos
     WHERE activo = 'S';
    RETURN v_valor;
  END fn_valor_inventario;

END pkg_reportes;
/
