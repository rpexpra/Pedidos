-- =====================================================================
-- 01_esquema.sql
-- Esquema de la aplicacion "Inventario y Ventas" (Oracle 19c).
-- Secuencias, tablas, constraints e indices.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Secuencias
-- ---------------------------------------------------------------------
CREATE SEQUENCE seq_categorias START WITH 1 INCREMENT BY 1 NOCACHE;
CREATE SEQUENCE seq_proveedores START WITH 1 INCREMENT BY 1 NOCACHE;
CREATE SEQUENCE seq_productos START WITH 1 INCREMENT BY 1 NOCACHE;
CREATE SEQUENCE seq_clientes START WITH 1 INCREMENT BY 1 NOCACHE;
CREATE SEQUENCE seq_pedidos START WITH 1 INCREMENT BY 1 NOCACHE;
CREATE SEQUENCE seq_detalle_pedido START WITH 1 INCREMENT BY 1 NOCACHE;
CREATE SEQUENCE seq_pagos START WITH 1 INCREMENT BY 1 NOCACHE;
CREATE SEQUENCE seq_movimientos START WITH 1 INCREMENT BY 1 NOCACHE;

-- ---------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------
CREATE TABLE categorias (
  id_categoria NUMBER(6) NOT NULL,
  nombre VARCHAR2(60) NOT NULL,
  descripcion VARCHAR2(200),
  CONSTRAINT pk_categorias PRIMARY KEY (id_categoria),
  CONSTRAINT uq_categorias_nombre UNIQUE (nombre)
);

CREATE TABLE proveedores (
  id_proveedor NUMBER(6) NOT NULL,
  nombre VARCHAR2(100) NOT NULL,
  contacto VARCHAR2(100),
  telefono VARCHAR2(30),
  email VARCHAR2(120),
  activo CHAR(1) DEFAULT 'S' NOT NULL,
  CONSTRAINT pk_proveedores PRIMARY KEY (id_proveedor),
  CONSTRAINT ck_proveedores_activo CHECK (activo IN ('S', 'N'))
);

CREATE TABLE productos (
  id_producto NUMBER(8) NOT NULL,
  sku VARCHAR2(30) NOT NULL,
  nombre VARCHAR2(120) NOT NULL,
  descripcion VARCHAR2(400),
  id_categoria NUMBER(6) NOT NULL,
  id_proveedor NUMBER(6),
  precio_compra NUMBER(12,2) DEFAULT 0 NOT NULL,
  precio_venta NUMBER(12,2) DEFAULT 0 NOT NULL,
  stock_actual NUMBER(10) DEFAULT 0 NOT NULL,
  stock_reservado NUMBER(10) DEFAULT 0 NOT NULL,
  stock_minimo NUMBER(10) DEFAULT 0 NOT NULL,
  stock_maximo NUMBER(10),
  activo CHAR(1) DEFAULT 'S' NOT NULL,
  creado_en TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
  actualizado_en TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT pk_productos PRIMARY KEY (id_producto),
  CONSTRAINT uq_productos_sku UNIQUE (sku),
  CONSTRAINT fk_productos_categoria FOREIGN KEY (id_categoria) REFERENCES categorias (id_categoria),
  CONSTRAINT fk_productos_proveedor FOREIGN KEY (id_proveedor) REFERENCES proveedores (id_proveedor),
  CONSTRAINT ck_productos_precio_compra CHECK (precio_compra >= 0),
  CONSTRAINT ck_productos_precio_venta CHECK (precio_venta >= 0),
  CONSTRAINT ck_productos_activo CHECK (activo IN ('S', 'N')),
  CONSTRAINT ck_productos_stock_actual CHECK (stock_actual >= 0),
  CONSTRAINT ck_productos_stock_reservado CHECK (stock_reservado >= 0),
  CONSTRAINT ck_productos_stock_reservado_actual CHECK (stock_reservado <= stock_actual),
  CONSTRAINT ck_productos_stock_minimo CHECK (stock_minimo >= 0),
  CONSTRAINT ck_productos_stock_maximo CHECK (stock_maximo IS NULL OR stock_maximo >= stock_minimo)
);

CREATE TABLE clientes (
  id_cliente NUMBER(8) NOT NULL,
  documento VARCHAR2(20) NOT NULL,
  nombre VARCHAR2(120) NOT NULL,
  email VARCHAR2(120),
  telefono VARCHAR2(30),
  direccion VARCHAR2(200),
  activo CHAR(1) DEFAULT 'S' NOT NULL,
  creado_en TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT pk_clientes PRIMARY KEY (id_cliente),
  CONSTRAINT uq_clientes_documento UNIQUE (documento),
  CONSTRAINT ck_clientes_activo CHECK (activo IN ('S', 'N'))
);

CREATE TABLE pedidos (
  id_pedido NUMBER(10) NOT NULL,
  id_cliente NUMBER(8) NOT NULL,
  fecha_pedido TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
  estado VARCHAR2(20) DEFAULT 'PENDIENTE' NOT NULL,
  subtotal NUMBER(14,2) DEFAULT 0 NOT NULL,
  impuesto NUMBER(14,2) DEFAULT 0 NOT NULL,
  total NUMBER(14,2) DEFAULT 0 NOT NULL,
  notas VARCHAR2(400),
  motivo_cancelacion VARCHAR2(300),
  fecha_confirmacion TIMESTAMP,
  fecha_pago TIMESTAMP,
  fecha_envio TIMESTAMP,
  fecha_entrega TIMESTAMP,
  creado_por VARCHAR2(60) NOT NULL,
  actualizado_en TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT pk_pedidos PRIMARY KEY (id_pedido),
  CONSTRAINT fk_pedidos_cliente FOREIGN KEY (id_cliente) REFERENCES clientes (id_cliente),
  CONSTRAINT ck_pedidos_estado CHECK (estado IN ('PENDIENTE', 'CONFIRMADO', 'PAGADO', 'ENVIADO', 'ENTREGADO', 'CANCELADO')),
  CONSTRAINT ck_pedidos_totales CHECK (subtotal >= 0 AND impuesto >= 0 AND total >= 0)
);

CREATE TABLE detalle_pedido (
  id_detalle NUMBER(10) NOT NULL,
  id_pedido NUMBER(10) NOT NULL,
  id_producto NUMBER(8) NOT NULL,
  cantidad NUMBER(10) NOT NULL,
  precio_unitario NUMBER(12,2) NOT NULL,
  descuento_pct NUMBER(5,2) DEFAULT 0 NOT NULL,
  subtotal NUMBER(14,2) NOT NULL,
  CONSTRAINT pk_detalle_pedido PRIMARY KEY (id_detalle),
  CONSTRAINT uq_detalle_pedido_producto UNIQUE (id_pedido, id_producto),
  CONSTRAINT fk_detalle_pedido_pedido FOREIGN KEY (id_pedido) REFERENCES pedidos (id_pedido) ON DELETE CASCADE,
  CONSTRAINT fk_detalle_pedido_producto FOREIGN KEY (id_producto) REFERENCES productos (id_producto),
  CONSTRAINT ck_detalle_cantidad CHECK (cantidad > 0),
  CONSTRAINT ck_detalle_descuento CHECK (descuento_pct BETWEEN 0 AND 100),
  CONSTRAINT ck_detalle_subtotal CHECK (subtotal >= 0)
);

CREATE TABLE pagos (
  id_pago NUMBER(10) NOT NULL,
  id_pedido NUMBER(10) NOT NULL,
  fecha_pago TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
  monto NUMBER(14,2) NOT NULL,
  metodo VARCHAR2(20) NOT NULL,
  referencia VARCHAR2(80),
  estado VARCHAR2(15) DEFAULT 'APLICADO' NOT NULL,
  CONSTRAINT pk_pagos PRIMARY KEY (id_pago),
  CONSTRAINT uq_pagos_pedido UNIQUE (id_pedido),
  CONSTRAINT fk_pagos_pedido FOREIGN KEY (id_pedido) REFERENCES pedidos (id_pedido) ON DELETE CASCADE,
  CONSTRAINT ck_pagos_monto CHECK (monto >= 0),
  CONSTRAINT ck_pagos_metodo CHECK (metodo IN ('EFECTIVO', 'TARJETA', 'TRANSFERENCIA')),
  CONSTRAINT ck_pagos_estado CHECK (estado IN ('APLICADO', 'REEMBOLSADO'))
);

CREATE TABLE inventario_movimientos (
  id_movimiento NUMBER(12) NOT NULL,
  id_producto NUMBER(8) NOT NULL,
  tipo VARCHAR2(15) NOT NULL,
  cantidad NUMBER(10) NOT NULL,
  stock_anterior NUMBER(10) NOT NULL,
  stock_nuevo NUMBER(10) NOT NULL,
  costo_unitario NUMBER(12,2),
  id_pedido NUMBER(10),
  motivo VARCHAR2(200),
  referencia VARCHAR2(80),
  usuario VARCHAR2(60) NOT NULL,
  fecha TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT pk_inventario_movimientos PRIMARY KEY (id_movimiento),
  CONSTRAINT fk_mov_producto FOREIGN KEY (id_producto) REFERENCES productos (id_producto),
  CONSTRAINT fk_mov_pedido FOREIGN KEY (id_pedido) REFERENCES pedidos (id_pedido),
  CONSTRAINT ck_mov_tipo CHECK (tipo IN ('ENTRADA', 'SALIDA', 'AJUSTE_POS', 'AJUSTE_NEG')),
  CONSTRAINT ck_mov_cantidad CHECK (cantidad > 0),
  CONSTRAINT ck_mov_stock_anterior CHECK (stock_anterior >= 0),
  CONSTRAINT ck_mov_stock_nuevo CHECK (stock_nuevo >= 0)
);

-- ---------------------------------------------------------------------
-- Indices
-- ---------------------------------------------------------------------
CREATE INDEX idx_productos_categoria ON productos (id_categoria);
CREATE INDEX idx_productos_proveedor ON productos (id_proveedor);
CREATE INDEX idx_productos_nombre ON productos (nombre);
CREATE INDEX idx_clientes_nombre ON clientes (nombre);
CREATE INDEX idx_pedidos_cliente ON pedidos (id_cliente);
CREATE INDEX idx_pedidos_estado ON pedidos (estado);
CREATE INDEX idx_pedidos_fecha ON pedidos (fecha_pedido);
CREATE INDEX idx_detalle_producto ON detalle_pedido (id_producto);
CREATE INDEX idx_mov_producto_fecha ON inventario_movimientos (id_producto, fecha);
CREATE INDEX idx_mov_pedido ON inventario_movimientos (id_pedido);
CREATE INDEX idx_mov_fecha ON inventario_movimientos (fecha);
