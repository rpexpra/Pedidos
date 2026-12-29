// Pruebas de integración del backend contra Oracle 19c (node:test + fetch).
//
// ¿CÓMO SE EJECUTAN?
//   1) Crea un usuario de prueba en Oracle con privilegios equivalentes a PRACTICAS
//      (CREATE SESSION/TABLE/VIEW/SEQUENCE/PROCEDURE y quota ilimitada), por ejemplo PRACTICAS_TEST.
//   2) Configura sus credenciales de UNA de estas formas:
//        - Variables de entorno al ejecutar: DB_USER=PRACTICAS_TEST DB_PASSWORD=... (tienen prioridad)
//        - Archivo app/.env.test con DB_USER, DB_PASSWORD, DB_CONNECT_STRING y ALLOW_DB_INIT=true
//      (app/.env se carga primero; app/.env.test lo sobrescribe si existe; las variables del sistema mandan).
//   3) Ejecuta: npm run test:api   (o npm test para unitarias + integración).
//
// SEGURIDAD: esta suite BORRA Y RECREA el esquema del usuario configurado en DB_USER.
// Por eso ABORTA si DB_USER no termina exactamente en "_TEST". Nunca la ejecutes contra PRACTICAS.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import oracledb from 'oracledb';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(appRoot, '.env'), quiet: true });
const rutaEnvTest = path.join(appRoot, '.env.test');
if (fs.existsSync(rutaEnvTest)) dotenv.config({ path: rutaEnvTest, override: true, quiet: true });

// ------------------------- GUARDA DE SEGURIDAD OBLIGATORIA -------------------------
const DB_USER_EFECTIVO = String(process.env.DB_USER || '').trim();
if (!DB_USER_EFECTIVO.endsWith('_TEST')) {
  throw new Error(
    'SEGURIDAD: tests/api.test.mjs reinicia (borra y recrea) el esquema de la base de datos y solo puede ' +
      'ejecutarse con un usuario de prueba cuyo DB_USER termine en "_TEST". ' +
      `Valor actual de DB_USER: "${DB_USER_EFECTIVO || '(vacío)'}". ` +
      'Configura DB_USER=PRACTICAS_TEST y DB_PASSWORD en app/.env.test o en variables de entorno. ' +
      'No se ejecutó ninguna operación contra Oracle.'
  );
}

const { readConfig, serviceNameFromConnectString, esPasswordPlaceholder } = await import('../src/config.js');
const { initPool, closePool, getPool, lowerRows } = await import('../src/db.js');
const { deploySchema } = await import('../src/deploy.js');
const { createApp } = await import('../src/app.js');
const { ESTADOS_PEDIDO } = await import('../src/validators.js');
const { splitStatements } = await import('../src/sqlRunner.js');

// ------------------------------- ESTADO COMPARTIDO -------------------------------
let config;
let app;
let server;
let base;

let productoNuevoId; // TST-001 (editado)
let productoSinProveedorId; // TST-002
let clienteNuevoId; // TST-001
let clienteMinimoId; // TST-002
let pedidoCicloId;
let detalle1Id;
let detalle2Id;
let pedidoSinStockId;

// ----------------------------------- HELPERS -----------------------------------
async function api(method, ruta, body) {
  const opciones = { method, headers: {} };
  if (body !== undefined) {
    opciones.headers['Content-Type'] = 'application/json';
    opciones.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const respuesta = await fetch(base + ruta, opciones);
  const texto = await respuesta.text();
  let data = null;
  if (texto) {
    try {
      data = JSON.parse(texto);
    } catch {
      data = texto;
    }
  }
  return { status: respuesta.status, data, headers: respuesta.headers };
}

async function sql(consulta, binds = {}) {
  const conn = await getPool().getConnection();
  try {
    const resultado = await conn.execute(consulta, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return lowerRows(resultado.rows || []);
  } finally {
    await conn.release();
  }
}

async function sqlOne(consulta, binds = {}) {
  const filas = await sql(consulta, binds);
  return filas.length ? filas[0] : null;
}

function centavos(valor) {
  return Math.round(Number(valor) * 100);
}

function redondear2(valor) {
  return Math.round((Number(valor) + Number.EPSILON) * 100) / 100;
}

function fechaLocalYYYYMMDD(fecha) {
  const y = fecha.getFullYear();
  const m = String(fecha.getMonth() + 1).padStart(2, '0');
  const d = String(fecha.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function sumaDias(fecha, dias) {
  const copia = new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate());
  copia.setDate(copia.getDate() + dias);
  return copia;
}

function esperarError(respuesta, status, patron) {
  assert.equal(respuesta.status, status, `Se esperaba HTTP ${status} y llegó ${respuesta.status}: ${JSON.stringify(respuesta.data)}`);
  assert.ok(respuesta.data && typeof respuesta.data.error === 'string' && respuesta.data.error.length > 0, 'La respuesta de error debe tener {error}');
  if (patron) assert.match(respuesta.data.error, patron);
}

async function obtenerProductoPorSku(sku) {
  const r = await api('GET', `/api/productos?q=${encodeURIComponent(sku)}&activo=TODOS`);
  assert.equal(r.status, 200);
  return r.data.find((p) => p.sku === sku) || null;
}

async function crearPedido(idCliente, notas = 'Pedido de prueba') {
  const r = await api('POST', '/api/pedidos', { id_cliente: idCliente, notas });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.estado, 'PENDIENTE');
  return r.data.id_pedido;
}

async function agregarLinea(idPedido, idProducto, cantidad, descuento_pct = 0) {
  const r = await api('POST', `/api/pedidos/${idPedido}/detalle`, { id_producto: idProducto, cantidad, descuento_pct });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}

// ----------------------------------- ARRANQUE -----------------------------------
before(async () => {
  config = readConfig(process.env);
  if (esPasswordPlaceholder(config.dbPassword)) {
    throw new Error(
      'Configuración de pruebas incompleta: DB_PASSWORD falta o sigue siendo el placeholder. ' +
        'Usa app/.env.test o variables de entorno con la contraseña del usuario de pruebas.'
    );
  }
  assert.ok(config.dbUser.endsWith('_TEST'), 'DB_USER debe terminar en _TEST');

  await initPool(config);

  // Despliegue inicial limpio directo con el pool (no depende de la ruta HTTP)
  const conn = await getPool().getConnection();
  try {
    const estado = await deploySchema(conn, { reset: true, allowDbInit: true });
    assert.equal(estado.esquema_listo, true, `El despliegue inicial falló: ${JSON.stringify(estado.faltantes)} inválidos=${estado.invalidos}`);
  } finally {
    await conn.close();
  }

  app = createApp({ allowDbInit: true, config });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  }
  await closePool();
});

// ================================================================================
// 1. SALUD, ESTADO DEL ESQUEMA, 404 Y JSON MAL FORMADO
// ================================================================================
test('01 · health 200, admin estado listo (28 válidos, 0 inválidos), headers y 404/JSON inválido', async () => {
  const salud = await api('GET', '/api/health');
  assert.equal(salud.status, 200, JSON.stringify(salud.data));
  assert.equal(salud.data.ok, true);
  assert.equal(salud.data.db.conectada, true);
  assert.equal(salud.data.db.usuario, config.dbUser);
  assert.equal(salud.data.db.servicio, serviceNameFromConnectString(config.dbConnectString));
  assert.ok(typeof salud.data.db.version === 'string' && salud.data.db.version.length > 0);
  assert.equal(salud.data.db.esquema_listo, true);
  assert.equal(salud.data.db.objetos_validos, 28);
  assert.equal(salud.data.db.objetos_invalidos, 0);

  // Headers de seguridad
  assert.equal(salud.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(salud.headers.get('x-frame-options'), 'DENY');
  assert.equal(salud.headers.get('referrer-policy'), 'no-referrer');
  const csp = salud.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self' 'unsafe-inline'/);
  assert.match(csp, /style-src 'self' 'unsafe-inline'/);
  assert.match(csp, /img-src 'self' data:/);
  assert.equal(salud.headers.get('x-powered-by'), null);
  assert.equal(salud.headers.get('access-control-allow-origin'), null);

  const estado = await api('GET', '/api/admin/estado');
  assert.equal(estado.status, 200);
  assert.equal(estado.data.esquema_listo, true);
  assert.equal(estado.data.total_validos, 28);
  assert.equal(estado.data.invalidos, 0);
  assert.deepEqual(estado.data.faltantes, []);
  assert.deepEqual(estado.data.objetos, {
    tablas: 8,
    vistas: 6,
    packages: 3,
    package_bodies: 3,
    secuencias: 8,
    indices: 11,
  });
  assert.deepEqual(estado.data.filas, {
    productos: 12,
    clientes: 6,
    pedidos: 6,
    detalle_pedido: 12,
    pagos: 4,
    inventario_movimientos: 16,
  });
  assert.equal(estado.data.permitir_inicializacion, true);

  const noExiste = await api('GET', '/api/ruta-que-no-existe');
  esperarError(noExiste, 404, /Recurso no encontrado/);

  const jsonMalo = await api('POST', '/api/clientes', '{"documento": ');
  esperarError(jsonMalo, 400, /JSON inválido/);
});

// ================================================================================
// 2. DASHBOARD CON DATOS DEL SEED
// ================================================================================
test('02 · dashboard con seed: resumen, stock bajo, pedidos por estado, movimientos y últimos pedidos', async () => {
  const r = await api('GET', '/api/dashboard');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = r.data;

  assert.equal(d.resumen.productos_activos, 12);
  assert.equal(d.resumen.productos_bajo_stock, 3);
  assert.equal(d.resumen.unidades_stock, 390);
  assert.equal(centavos(d.resumen.valor_inventario), centavos(125700));
  assert.equal(d.resumen.clientes_activos, 6);
  assert.equal(d.resumen.pedidos_abiertos, 3);
  assert.equal(d.resumen.pedidos_mes, 5);
  assert.ok(d.resumen.ventas_totales > 0);
  assert.equal(centavos(d.resumen.ventas_totales), centavos(6185.87));
  assert.equal(centavos(d.resumen.ventas_mes), centavos(d.resumen.ventas_totales));

  // Stock bajo: productos 4, 7 y 8, ordenados por (stock_actual - stock_minimo), nombre
  assert.equal(d.stock_bajo.length, 3);
  assert.deepEqual(new Set(d.stock_bajo.map((p) => p.id_producto)), new Set([4, 7, 8]));
  for (let i = 0; i < d.stock_bajo.length; i += 1) {
    const p = d.stock_bajo[i];
    assert.equal(p.activo, true);
    assert.equal(p.bajo_stock, true);
    assert.ok(p.stock_actual <= p.stock_minimo);
    assert.equal(p.stock_disponible, p.stock_actual - p.stock_reservado);
    const dif = p.stock_actual - p.stock_minimo;
    if (i > 0) {
      const previo = d.stock_bajo[i - 1];
      const difPrevia = previo.stock_actual - previo.stock_minimo;
      assert.ok(dif > difPrevia || (dif === difPrevia && previo.nombre.localeCompare(p.nombre, 'es') <= 0), 'Orden de stock bajo incorrecto');
    }
  }

  assert.equal(d.movimientos_recientes.length, 8);
  assert.equal(d.movimientos_recientes[0].tipo, 'SALIDA');
  assert.ok(d.movimientos_recientes[0].id_movimiento >= d.movimientos_recientes[1].id_movimiento);
  for (const m of d.movimientos_recientes) {
    for (const campo of ['id_movimiento', 'id_producto', 'sku', 'producto', 'tipo', 'cantidad', 'stock_anterior', 'stock_nuevo', 'usuario', 'fecha']) {
      assert.ok(campo in m, `Falta ${campo} en movimiento reciente`);
    }
    assert.equal(typeof m.id_movimiento, 'number');
  }

  // Pedidos por estado: 6 estados en orden fijo y 1 pedido del seed en cada uno
  assert.deepEqual(d.pedidos_por_estado.map((e) => e.estado), ESTADOS_PEDIDO);
  for (const e of d.pedidos_por_estado) {
    assert.equal(e.cantidad, 1, `El seed debe tener 1 pedido en ${e.estado}`);
    assert.ok(e.monto_total > 0);
  }
  // Contraste con agregación directa sobre pedidos
  const agregado = await sql('SELECT estado, COUNT(*) AS cantidad, NVL(ROUND(SUM(total), 2), 0) AS monto_total FROM pedidos GROUP BY estado');
  const mapa = new Map(agregado.map((a) => [a.estado, a]));
  for (const e of d.pedidos_por_estado) {
    const real = mapa.get(e.estado);
    assert.ok(real, `Sin fila directa para ${e.estado}`);
    assert.equal(e.cantidad, Number(real.cantidad));
    assert.equal(centavos(e.monto_total), centavos(real.monto_total));
  }

  assert.equal(d.ultimos_pedidos.length, 6);
  assert.deepEqual(d.ultimos_pedidos.map((p) => p.id_pedido), [6, 5, 4, 3, 2, 1]);
  assert.equal(d.ultimos_pedidos[0].estado, 'CANCELADO');
  assert.equal(d.ultimos_pedidos[0].estado_pago, 'REEMBOLSADO');
  assert.equal(d.ultimos_pedidos[0].cliente_documento, 'CLI-006');
});

// ================================================================================
// 3. PRODUCTOS: LISTAR, FILTROS, CREAR, DUPLICADO, ACTUALIZAR, DESACTIVAR
// ================================================================================
test('03 · productos: listado, filtros, creación, SKU duplicado, actualización y activar/desactivar', async () => {
  const lista = await api('GET', '/api/productos');
  assert.equal(lista.status, 200);
  assert.equal(lista.data.length, 12);
  const kb = lista.data.find((p) => p.sku === 'KB-001');
  assert.deepEqual(kb, {
    id_producto: 1,
    sku: 'KB-001',
    nombre: 'Teclado mecánico RGB',
    descripcion: null,
    id_categoria: 1,
    categoria: 'Periféricos',
    id_proveedor: 1,
    proveedor: 'TecnoImport S.A.',
    precio_compra: 520,
    precio_venta: 899,
    stock_actual: 38,
    stock_reservado: 0,
    stock_disponible: 38,
    stock_minimo: 10,
    stock_maximo: 80,
    activo: true,
    bajo_stock: false,
  });
  // Orden por nombre (el mismo que aplica Oracle) y booleanos reales
  const ordenSql = await sql("SELECT nombre FROM v_productos WHERE activo = 'S' ORDER BY nombre ASC, id_producto ASC");
  assert.deepEqual(
    lista.data.map((p) => p.nombre),
    ordenSql.map((r) => r.nombre),
    'Productos debe venir ordenado por nombre'
  );
  assert.equal(typeof kb.activo, 'boolean');
  assert.equal(typeof kb.bajo_stock, 'boolean');

  // Filtros
  const q1 = await api('GET', '/api/productos?q=teclado');
  assert.deepEqual(q1.data.map((p) => p.sku), ['KB-001']);
  const q2 = await api('GET', '/api/productos?q=monitor');
  assert.deepEqual(q2.data.map((p) => p.sku), ['MON-004']);
  const cat2 = await api('GET', '/api/productos?id_categoria=2');
  assert.equal(cat2.data.length, 2);
  assert.ok(cat2.data.every((p) => p.id_categoria === 2));
  const bajos = await api('GET', '/api/productos?bajo_stock=1');
  assert.deepEqual(new Set(bajos.data.map((p) => p.id_producto)), new Set([4, 7, 8]));
  const combo = await api('GET', '/api/productos?q=ssd&id_categoria=2');
  assert.deepEqual(combo.data.map((p) => p.sku), ['SSD-005']);
  const todos = await api('GET', '/api/productos?activo=TODOS');
  assert.equal(todos.data.length, 12);
  const inactivos = await api('GET', '/api/productos?activo=N');
  assert.equal(inactivos.data.length, 0);
  esperarError(await api('GET', '/api/productos?id_categoria=abc'), 400);
  esperarError(await api('GET', '/api/productos?activo=X'), 400);
  esperarError(await api('GET', '/api/productos?bajo_stock=quizas'), 400);

  // Crear producto (201, stock inicial 0)
  const body = {
    sku: 'TST-001',
    nombre: 'Producto de prueba',
    descripcion: 'Creado por tests de integración',
    id_categoria: 1,
    id_proveedor: 1,
    precio_compra: 100,
    precio_venta: 150,
    stock_minimo: 2,
    stock_maximo: 20,
  };
  const creado = await api('POST', '/api/productos', body);
  assert.equal(creado.status, 201, JSON.stringify(creado.data));
  assert.equal(creado.data.sku, 'TST-001');
  assert.equal(creado.data.nombre, 'Producto de prueba');
  assert.equal(creado.data.id_categoria, 1);
  assert.equal(creado.data.categoria, 'Periféricos');
  assert.equal(creado.data.id_proveedor, 1);
  assert.equal(creado.data.proveedor, 'TecnoImport S.A.');
  assert.equal(creado.data.precio_compra, 100);
  assert.equal(creado.data.precio_venta, 150);
  assert.equal(creado.data.stock_actual, 0);
  assert.equal(creado.data.stock_reservado, 0);
  assert.equal(creado.data.stock_disponible, 0);
  assert.equal(creado.data.stock_minimo, 2);
  assert.equal(creado.data.stock_maximo, 20);
  assert.equal(creado.data.activo, true);
  assert.equal(creado.data.bajo_stock, true);
  assert.equal(typeof creado.data.id_producto, 'number');
  productoNuevoId = creado.data.id_producto;
  assert.ok(productoNuevoId > 12);

  // SKU duplicado -> 400 (paquete) o 409; mensaje en español sin prefijo ORA-
  const duplicado = await api('POST', '/api/productos', body);
  assert.ok([400, 409].includes(duplicado.status), `Estado inesperado para SKU duplicado: ${duplicado.status}`);
  assert.match(duplicado.data.error, /SKU|existe/i);
  assert.ok(!/ORA-\d+/.test(duplicado.data.error), 'El mensaje no debe incluir el prefijo ORA-');

  // Validaciones y errores de negocio
  esperarError(await api('POST', '/api/productos', { ...body, sku: '' }), 400);
  esperarError(await api('POST', '/api/productos', { ...body, sku: 'TST-X1', nombre: '   ' }), 400);
  esperarError(await api('POST', '/api/productos', { ...body, sku: 'TST-X2', id_categoria: undefined }), 400);
  esperarError(await api('POST', '/api/productos', { ...body, sku: 'TST-X3', id_categoria: 9999 }), 400, /categor/);
  esperarError(await api('POST', '/api/productos', { ...body, sku: 'TST-X4', id_proveedor: 9999 }), 400, /proveedor/);
  esperarError(await api('POST', '/api/productos', { ...body, sku: 'TST-X5', precio_compra: -1 }), 400);
  esperarError(await api('POST', '/api/productos', { ...body, sku: 'TST-X6', precio_venta: 'abc' }), 400);
  esperarError(await api('POST', '/api/productos', { ...body, sku: 'TST-X7', stock_minimo: 10, stock_maximo: 5 }), 400, /máximo/);
  esperarError(await api('POST', '/api/productos', { ...body, sku: 'TST-X8', nombre: 'x'.repeat(121) }), 400);
  esperarError(await api('POST', '/api/productos', { ...body, sku: 'x'.repeat(31), nombre: 'Largo' }), 400);
  esperarError(await api('POST', '/api/productos', null), 400);
  assert.equal(await obtenerProductoPorSku('TST-X3'), null);

  // Producto mínimo (proveedor null, stock_minimo por defecto 0, stock_maximo null)
  const minimo = await api('POST', '/api/productos', {
    sku: 'TST-002',
    nombre: 'Producto mínimo',
    id_categoria: 2,
    precio_compra: 10,
    precio_venta: 20,
  });
  assert.equal(minimo.status, 201, JSON.stringify(minimo.data));
  assert.equal(minimo.data.id_proveedor, null);
  assert.equal(minimo.data.proveedor, null);
  assert.equal(minimo.data.stock_minimo, 0);
  assert.equal(minimo.data.stock_maximo, null);
  assert.equal(minimo.data.activo, true);
  productoSinProveedorId = minimo.data.id_producto;

  // Actualizar producto (no cambia stock; cambia datos maestros)
  const editado = await api('PUT', `/api/productos/${productoNuevoId}`, {
    sku: 'TST-001',
    nombre: 'Producto de prueba editado',
    descripcion: 'Descripción actualizada',
    id_categoria: 2,
    id_proveedor: null,
    precio_compra: 120,
    precio_venta: 180,
    stock_minimo: 3,
    stock_maximo: 30,
  });
  assert.equal(editado.status, 200, JSON.stringify(editado.data));
  assert.equal(editado.data.id_producto, productoNuevoId);
  assert.equal(editado.data.nombre, 'Producto de prueba editado');
  assert.equal(editado.data.descripcion, 'Descripción actualizada');
  assert.equal(editado.data.id_categoria, 2);
  assert.equal(editado.data.categoria, 'Almacenamiento');
  assert.equal(editado.data.id_proveedor, null);
  assert.equal(editado.data.proveedor, null);
  assert.equal(editado.data.precio_compra, 120);
  assert.equal(editado.data.precio_venta, 180);
  assert.equal(editado.data.stock_actual, 0);
  assert.equal(editado.data.stock_minimo, 3);
  assert.equal(editado.data.stock_maximo, 30);

  // Actualizar preserva stock existente
  const editadoSku = await api('PUT', `/api/productos/${productoNuevoId}`, {
    sku: 'TST-001',
    nombre: 'Producto de prueba editado',
    id_categoria: 2,
    precio_compra: 120,
    precio_venta: 180,
    stock_minimo: 3,
  });
  assert.equal(editadoSku.status, 200);
  esperarError(await api('PUT', '/api/productos/999999', { ...body, stock_minimo: 0, stock_maximo: null }), 400, /no existe/);
  esperarError(await api('PUT', '/api/productos/abc', body), 400);
  esperarError(await api('PUT', `/api/productos/${productoNuevoId}`, { ...body, sku: 'TST-002' }), 400, /SKU|existe/i);

  // Desactivar / reactivar producto sin pedidos ni reservas
  esperarError(await api('PUT', `/api/productos/${productoSinProveedorId}/estado`, { activo: 'no' }), 400);
  esperarError(await api('PUT', `/api/productos/${productoSinProveedorId}/estado`, {}), 400);
  const desactivado = await api('PUT', `/api/productos/${productoSinProveedorId}/estado`, { activo: false });
  assert.equal(desactivado.status, 200, JSON.stringify(desactivado.data));
  assert.equal(desactivado.data.activo, false);
  const inactivos2 = await api('GET', '/api/productos?activo=N');
  assert.deepEqual(inactivos2.data.map((p) => p.id_producto), [productoSinProveedorId]);
  const porDefecto = await api('GET', '/api/productos');
  assert.equal(porDefecto.data.length, 13, 'El default activo=S no debe incluir el producto inactivo');
  const todos2 = await api('GET', '/api/productos?activo=TODOS');
  assert.equal(todos2.data.length, 14);
  const reactivado = await api('PUT', `/api/productos/${productoSinProveedorId}/estado`, { activo: true });
  assert.equal(reactivado.status, 200);
  assert.equal(reactivado.data.activo, true);

  // No permitir desactivar producto con pedido abierto (HUB-007 está en el pedido PENDIENTE 5)
  const bloqueado = await api('PUT', '/api/productos/7/estado', { activo: false });
  esperarError(bloqueado, 400, /pedidos abiertos/);
  const sigueActivo = await obtenerProductoPorSku('HUB-007');
  assert.equal(sigueActivo.activo, true);
});

// ================================================================================
// 4. INVENTARIO: ENTRADAS, SALIDAS, AJUSTES, KARDEX Y ERRORES
// ================================================================================
test('04 · inventario: entrada, salida, ajuste, kardex y errores de stock', async () => {
  const p1 = productoNuevoId;
  const p2 = productoSinProveedorId;

  // Sin movimientos iniciales para TST-001
  const vacio = await api('GET', `/api/inventario/movimientos?producto=${p1}`);
  assert.equal(vacio.status, 200);
  assert.deepEqual(vacio.data, []);

  // Entrada con costo explícito
  const e1 = await api('POST', '/api/inventario/entradas', {
    id_producto: p1,
    cantidad: 10,
    costo_unitario: 50,
    motivo: 'Compra test',
    referencia: 'FAC-1',
  });
  assert.equal(e1.status, 201, JSON.stringify(e1.data));
  assert.equal(e1.data.stock_nuevo, 10);
  assert.equal(typeof e1.data.id_movimiento, 'number');

  // Entrada sin costo (usa precio_compra = 120) y sin motivo (default del paquete)
  const e2 = await api('POST', '/api/inventario/entradas', { id_producto: p1, cantidad: 5 });
  assert.equal(e2.status, 201, JSON.stringify(e2.data));
  assert.equal(e2.data.stock_nuevo, 15);

  // Stock en producto
  let prod = await obtenerProductoPorSku('TST-001');
  assert.equal(prod.stock_actual, 15);
  assert.equal(prod.stock_reservado, 0);
  assert.equal(prod.stock_disponible, 15);

  // Kardex tras entradas (más reciente primero)
  let kardex = await api('GET', `/api/inventario/movimientos?producto=${p1}`);
  assert.equal(kardex.status, 200);
  assert.equal(kardex.data.length, 2);
  assert.equal(kardex.data[0].tipo, 'ENTRADA');
  assert.equal(kardex.data[0].cantidad, 5);
  assert.equal(kardex.data[0].costo_unitario, 120);
  assert.equal(kardex.data[0].motivo, 'Entrada de inventario');
  assert.equal(kardex.data[0].id_pedido, null);
  assert.equal(kardex.data[0].usuario, config.dbUser);
  assert.equal(kardex.data[0].sku, 'TST-001');
  assert.equal(kardex.data[0].stock_anterior, 10);
  assert.equal(kardex.data[0].stock_nuevo, 15);
  assert.equal(kardex.data[1].costo_unitario, 50);
  assert.equal(kardex.data[1].motivo, 'Compra test');
  assert.equal(kardex.data[1].referencia, 'FAC-1');
  assert.equal(kardex.data[1].stock_anterior, 0);
  assert.equal(kardex.data[1].stock_nuevo, 10);
  assert.ok(kardex.data[0].id_movimiento > kardex.data[1].id_movimiento);

  // Errores de entrada
  esperarError(await api('POST', '/api/inventario/entradas', { id_producto: p1, cantidad: 0 }), 400);
  esperarError(await api('POST', '/api/inventario/entradas', { id_producto: p1, cantidad: 1.5 }), 400);
  esperarError(await api('POST', '/api/inventario/entradas', { id_producto: p1, cantidad: 'abc' }), 400);
  esperarError(await api('POST', '/api/inventario/entradas', { id_producto: 999999, cantidad: 1 }), 400, /no existe/);
  esperarError(await api('POST', '/api/inventario/entradas', { id_producto: p1, cantidad: 1, costo_unitario: -1 }), 400);
  esperarError(await api('POST', '/api/inventario/entradas', { id_producto: p1, cantidad: 1, motivo: 'm'.repeat(201) }), 400);
  prod = await obtenerProductoPorSku('TST-001');
  assert.equal(prod.stock_actual, 15, 'Las entradas inválidas no deben modificar el stock');

  // Salida
  const s1 = await api('POST', '/api/inventario/salidas', {
    id_producto: p1,
    cantidad: 4,
    motivo: 'Salida test',
    referencia: 'SAL-1',
  });
  assert.equal(s1.status, 201, JSON.stringify(s1.data));
  assert.equal(s1.data.stock_nuevo, 11);
  prod = await obtenerProductoPorSku('TST-001');
  assert.equal(prod.stock_actual, 11);
  kardex = await api('GET', `/api/inventario/movimientos?producto=${p1}&tipo=SALIDA`);
  assert.equal(kardex.data.length, 1);
  assert.equal(kardex.data[0].cantidad, 4);
  assert.equal(kardex.data[0].stock_anterior, 15);
  assert.equal(kardex.data[0].stock_nuevo, 11);
  assert.equal(kardex.data[0].costo_unitario, 120);
  assert.equal(kardex.data[0].id_pedido, null);
  assert.equal(kardex.data[0].motivo, 'Salida test');
  assert.equal(kardex.data[0].referencia, 'SAL-1');

  // Salida excediendo lo disponible -> 400 con mensaje del paquete
  const excede = await api('POST', '/api/inventario/salidas', { id_producto: p1, cantidad: 12 });
  esperarError(excede, 400, /Stock disponible insuficiente/);
  assert.match(excede.data.error, /disponible 11/);
  assert.match(excede.data.error, /solicitado 12/);
  prod = await obtenerProductoPorSku('TST-001');
  assert.equal(prod.stock_actual, 11);
  assert.equal((await api('GET', `/api/inventario/movimientos?producto=${p1}`)).data.length, 3);

  // Ajuste por debajo de lo reservado (producto 3: stock 25, reservado 2 por pedido CONFIRMADO 4)
  const reservado = await api('POST', '/api/inventario/ajustes', { id_producto: 3, nuevo_stock: 1, motivo: 'No permitido' });
  esperarError(reservado, 400, /reservado/);
  const prod3 = await api('GET', '/api/productos?q=AU-003');
  assert.equal(prod3.data[0].stock_actual, 25);
  assert.equal(prod3.data[0].stock_reservado, 2);

  // Ajustes válidos (positivo y negativo) sobre TST-001 (stock 11)
  const a1 = await api('POST', '/api/inventario/ajustes', { id_producto: p1, nuevo_stock: 15, motivo: 'Conteo físico' });
  assert.equal(a1.status, 201, JSON.stringify(a1.data));
  assert.equal(a1.data.stock_nuevo, 15);
  const a2 = await api('POST', '/api/inventario/ajustes', { id_producto: p1, nuevo_stock: 12 });
  assert.equal(a2.status, 201, JSON.stringify(a2.data));
  assert.equal(a2.data.stock_nuevo, 12);
  esperarError(await api('POST', '/api/inventario/ajustes', { id_producto: p1, nuevo_stock: 12 }), 400, /El stock ya es 12/);
  esperarError(await api('POST', '/api/inventario/ajustes', { id_producto: p1, nuevo_stock: -1 }), 400);
  esperarError(await api('POST', '/api/inventario/ajustes', { id_producto: p1, nuevo_stock: 2.5 }), 400);
  esperarError(await api('POST', '/api/inventario/ajustes', { id_producto: p1 }), 400);

  // Kardex final de TST-001: 5 movimientos en orden descendente
  kardex = await api('GET', `/api/inventario/movimientos?producto=${p1}`);
  assert.equal(kardex.data.length, 5);
  assert.deepEqual(kardex.data.map((m) => m.tipo), ['AJUSTE_NEG', 'AJUSTE_POS', 'SALIDA', 'ENTRADA', 'ENTRADA']);
  assert.equal(kardex.data[0].cantidad, 3);
  assert.equal(kardex.data[0].stock_anterior, 15);
  assert.equal(kardex.data[0].stock_nuevo, 12);
  assert.equal(kardex.data[0].motivo, 'Ajuste de inventario');
  assert.equal(kardex.data[1].cantidad, 4);
  assert.equal(kardex.data[1].stock_anterior, 11);
  assert.equal(kardex.data[1].stock_nuevo, 15);
  assert.equal(kardex.data[1].motivo, 'Conteo físico');

  // Filtros, límite y validaciones
  assert.equal((await api('GET', `/api/inventario/movimientos?producto=${p1}&tipo=ENTRADA`)).data.length, 2);
  assert.equal((await api('GET', `/api/inventario/movimientos?producto=${p1}&limite=2`)).data.length, 2);
  const global = await api('GET', '/api/inventario/movimientos');
  assert.equal(global.status, 200);
  assert.equal(global.data.length, 16 + 5, 'Seed (16) + 5 movimientos de TST-001');
  assert.equal(global.data[0].id_producto, p1);
  esperarError(await api('GET', '/api/inventario/movimientos?limite=0'), 400);
  esperarError(await api('GET', '/api/inventario/movimientos?limite=501'), 400);
  esperarError(await api('GET', '/api/inventario/movimientos?limite=abc'), 400);
  esperarError(await api('GET', '/api/inventario/movimientos?tipo=FOO'), 400);
  esperarError(await api('GET', '/api/inventario/movimientos?producto=abc'), 400);

  // Stock inicial para TST-002 (se usará en pedidos): 5 unidades
  const eP2 = await api('POST', '/api/inventario/entradas', { id_producto: p2, cantidad: 5, motivo: 'Stock para pedidos' });
  assert.equal(eP2.status, 201, JSON.stringify(eP2.data));
  assert.equal(eP2.data.stock_nuevo, 5);
});

// ================================================================================
// 5. CLIENTES: CREAR, DUPLICADO, ACTUALIZAR, DESACTIVAR
// ================================================================================
test('05 · clientes: listado, filtros, alta, duplicado, edición y activar/desactivar', async () => {
  const lista = await api('GET', '/api/clientes');
  assert.equal(lista.status, 200);
  assert.equal(lista.data.length, 6);
  const ana = lista.data.find((c) => c.documento === 'CLI-001');
  assert.ok(ana, 'Debe existir CLI-001');
  assert.equal(ana.id_cliente, 1);
  assert.equal(ana.nombre, 'Ana María López');
  assert.equal(ana.email, 'ana.lopez@example.com');
  assert.equal(ana.telefono, '55-1111-2222');
  assert.equal(ana.direccion, 'Av. Reforma 120, Ciudad de México');
  assert.equal(ana.activo, true);
  assert.equal(typeof ana.activo, 'boolean');
  assert.ok(!Number.isNaN(Date.parse(ana.creado_en)), 'creado_en debe ser una fecha ISO');
  for (const campo of ['id_cliente', 'documento', 'nombre', 'email', 'telefono', 'direccion', 'activo', 'creado_en']) {
    assert.ok(campo in ana, `Falta el campo ${campo} en cliente`);
  }

  // Filtros
  assert.deepEqual((await api('GET', '/api/clientes?q=ana')).data.map((c) => c.documento), ['CLI-001']);
  assert.deepEqual((await api('GET', '/api/clientes?q=CLI-003')).data.map((c) => c.documento), ['CLI-003']);
  assert.equal((await api('GET', '/api/clientes?q=example.com')).data.length, 6);
  assert.equal((await api('GET', '/api/clientes?activo=N')).data.length, 0);
  assert.equal((await api('GET', '/api/clientes?activo=TODOS')).data.length, 6);
  esperarError(await api('GET', '/api/clientes?activo=X'), 400);

  // Crear cliente
  const creado = await api('POST', '/api/clientes', {
    documento: 'TST-001',
    nombre: 'Cliente Prueba',
    email: 'cliente.prueba@example.com',
    telefono: '55-0000-0000',
    direccion: 'Calle Prueba 1',
  });
  assert.equal(creado.status, 201, JSON.stringify(creado.data));
  assert.equal(creado.data.documento, 'TST-001');
  assert.equal(creado.data.nombre, 'Cliente Prueba');
  assert.equal(creado.data.email, 'cliente.prueba@example.com');
  assert.equal(creado.data.telefono, '55-0000-0000');
  assert.equal(creado.data.direccion, 'Calle Prueba 1');
  assert.equal(creado.data.activo, true);
  assert.ok(!Number.isNaN(Date.parse(creado.data.creado_en)));
  clienteNuevoId = creado.data.id_cliente;
  assert.ok(clienteNuevoId > 6);

  // Documento duplicado -> 409
  const dup = await api('POST', '/api/clientes', { documento: 'TST-001', nombre: 'Otro cliente' });
  esperarError(dup, 409, /documento/i);
  assert.ok(!/ORA-\d+/.test(dup.data.error));

  // Validaciones
  esperarError(await api('POST', '/api/clientes', { nombre: 'Sin documento' }), 400, /documento/);
  esperarError(await api('POST', '/api/clientes', { documento: 'TST-X1' }), 400, /nombre/);
  esperarError(await api('POST', '/api/clientes', { documento: 'TST-X2', nombre: '   ' }), 400);
  esperarError(await api('POST', '/api/clientes', { documento: 'x'.repeat(21), nombre: 'Largo' }), 400);
  esperarError(await api('POST', '/api/clientes', { documento: 'TST-X3', nombre: 'Largo', email: 'x'.repeat(121) }), 400);
  esperarError(await api('POST', '/api/clientes', { documento: 'TST-X4', nombre: 'Mal', telefono: 12345 }), 400);

  // Cliente mínimo (campos opcionales null)
  const minimo = await api('POST', '/api/clientes', { documento: 'TST-002', nombre: 'Cliente Mínimo' });
  assert.equal(minimo.status, 201, JSON.stringify(minimo.data));
  assert.equal(minimo.data.email, null);
  assert.equal(minimo.data.telefono, null);
  assert.equal(minimo.data.direccion, null);
  assert.equal(minimo.data.activo, true);
  clienteMinimoId = minimo.data.id_cliente;

  // Actualizar
  const editado = await api('PUT', `/api/clientes/${clienteNuevoId}`, {
    documento: 'TST-001',
    nombre: 'Cliente Prueba Editado',
    email: 'editado@example.com',
  });
  assert.equal(editado.status, 200, JSON.stringify(editado.data));
  assert.equal(editado.data.id_cliente, clienteNuevoId);
  assert.equal(editado.data.nombre, 'Cliente Prueba Editado');
  assert.equal(editado.data.email, 'editado@example.com');
  assert.equal(editado.data.telefono, null);
  assert.equal(editado.data.direccion, null);
  assert.equal(editado.data.activo, true);

  esperarError(await api('PUT', '/api/clientes/999999', { documento: 'TST-999', nombre: 'No existe' }), 404);
  esperarError(await api('PUT', `/api/clientes/${clienteNuevoId}`, { documento: 'CLI-001', nombre: 'Duplicado' }), 409, /documento/i);
  esperarError(await api('PUT', `/api/clientes/${clienteNuevoId}`, { documento: 'TST-001' }), 400, /nombre/);
  esperarError(await api('PUT', '/api/clientes/abc', { documento: 'TST-001', nombre: 'X' }), 400);
  const sigueIgual = await api('GET', '/api/clientes?q=TST-001');
  assert.equal(sigueIgual.data.length, 1);
  assert.equal(sigueIgual.data[0].documento, 'TST-001');
  assert.equal(sigueIgual.data[0].nombre, 'Cliente Prueba Editado');

  // Desactivar bloqueado por pedidos abiertos (cliente 3 tiene pedido PAGADO 3; cliente 4 CONFIRMADO 4; cliente 5 PENDIENTE 5)
  for (const idClienteConPedido of [3, 4, 5]) {
    const bloqueo = await api('PUT', `/api/clientes/${idClienteConPedido}/estado`, { activo: false });
    esperarError(bloqueo, 409, /pedidos abiertos; no se puede desactivar/);
    assert.equal(bloqueo.data.error, 'El cliente tiene pedidos abiertos; no se puede desactivar');
  }
  assert.equal((await api('GET', '/api/clientes?q=CLI-005')).data[0].activo, true);

  // Desactivar / reactivar cliente sin pedidos abiertos
  esperarError(await api('PUT', `/api/clientes/${clienteNuevoId}/estado`, { activo: 'no' }), 400);
  const off = await api('PUT', `/api/clientes/${clienteNuevoId}/estado`, { activo: false });
  assert.equal(off.status, 200, JSON.stringify(off.data));
  assert.equal(off.data.activo, false);
  const soloInactivos = await api('GET', '/api/clientes?activo=N');
  assert.deepEqual(soloInactivos.data.map((c) => c.id_cliente), [clienteNuevoId]);
  const activos = await api('GET', '/api/clientes');
  assert.ok(!activos.data.some((c) => c.id_cliente === clienteNuevoId));
  const todos = await api('GET', '/api/clientes?activo=TODOS');
  assert.equal(todos.data.length, 8);
  const on = await api('PUT', `/api/clientes/${clienteNuevoId}/estado`, { activo: true });
  assert.equal(on.status, 200);
  assert.equal(on.data.activo, true);
  esperarError(await api('PUT', '/api/clientes/999999/estado', { activo: false }), 404);
  esperarError(await api('PUT', '/api/clientes/1/estado', {}), 400);
});

// ================================================================================
// 6. CICLO COMPLETO DE PEDIDO CON PRODUCTO NUEVO
// ================================================================================
test('06 · ciclo completo de pedido: crear → líneas → confirmar → pagar → enviar → entregar', async () => {
  const p1 = productoNuevoId; // TST-001: stock 12, precio_venta 180, precio_compra 120
  const p2 = productoSinProveedorId; // TST-002: stock 5, precio_venta 20, precio_compra 10

  const creado = await api('POST', '/api/pedidos', { id_cliente: clienteNuevoId, notas: 'Pedido de prueba' });
  assert.equal(creado.status, 201, JSON.stringify(creado.data));
  assert.equal(creado.data.estado, 'PENDIENTE');
  pedidoCicloId = creado.data.id_pedido;
  assert.ok(pedidoCicloId > 6);

  // Línea 1: p1 x2 sin descuento -> 360 + IVA 57.60 = 417.60
  const l1 = await agregarLinea(pedidoCicloId, p1, 2, 0);
  detalle1Id = l1.id_detalle;
  assert.equal(centavos(l1.subtotal), centavos(360));
  assert.equal(centavos(l1.impuesto), centavos(57.6));
  assert.equal(centavos(l1.total), centavos(417.6));

  // Línea 2: p2 x1 con 10% -> 18; totales 378 + 60.48 = 438.48
  const l2 = await agregarLinea(pedidoCicloId, p2, 1, 10);
  detalle2Id = l2.id_detalle;
  assert.notEqual(detalle2Id, detalle1Id);
  assert.equal(centavos(l2.subtotal), centavos(378));
  assert.equal(centavos(l2.impuesto), centavos(60.48));
  assert.equal(centavos(l2.total), centavos(438.48));

  // Mismo producto otra vez: suma cantidad (2+1=3) y conserva id_detalle
  const l1bis = await agregarLinea(pedidoCicloId, p1, 1, 0);
  assert.equal(l1bis.id_detalle, detalle1Id);
  assert.equal(centavos(l1bis.subtotal), centavos(558)); // 540 + 18
  assert.equal(centavos(l1bis.impuesto), centavos(89.28));
  assert.equal(centavos(l1bis.total), centavos(647.28));

  // Actualizar línea 1: p1 x2 con 50% -> 180; totales 198 + 31.68 = 229.68
  const act = await api('PUT', `/api/pedidos/${pedidoCicloId}/detalle/${detalle1Id}`, { cantidad: 2, descuento_pct: 50 });
  assert.equal(act.status, 200, JSON.stringify(act.data));
  assert.equal(act.data.id_detalle, detalle1Id);
  assert.equal(centavos(act.data.subtotal), centavos(198));
  assert.equal(centavos(act.data.impuesto), centavos(31.68));
  assert.equal(centavos(act.data.total), centavos(229.68));

  // Eliminar línea 2 -> queda solo 180 + 28.80 = 208.80
  const del = await api('DELETE', `/api/pedidos/${pedidoCicloId}/detalle/${detalle2Id}`);
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.equal(del.data.ok, true);
  assert.equal(centavos(del.data.subtotal), centavos(180));
  assert.equal(centavos(del.data.impuesto), centavos(28.8));
  assert.equal(centavos(del.data.total), centavos(208.8));

  // Re-agregar línea 2: p2 x2 sin descuento -> 40; totales 220 + 35.20 = 255.20
  const l2b = await agregarLinea(pedidoCicloId, p2, 2, 0);
  assert.notEqual(l2b.id_detalle, detalle2Id, 'La línea re-agregada debe tener un id nuevo');
  detalle2Id = l2b.id_detalle;
  assert.equal(centavos(l2b.subtotal), centavos(220));
  assert.equal(centavos(l2b.impuesto), centavos(35.2));
  assert.equal(centavos(l2b.total), centavos(255.2));

  // Detalle del pedido en estado PENDIENTE
  let detalle = await api('GET', `/api/pedidos/${pedidoCicloId}`);
  assert.equal(detalle.status, 200, JSON.stringify(detalle.data));
  assert.equal(detalle.data.pedido.id_pedido, pedidoCicloId);
  assert.equal(detalle.data.pedido.id_cliente, clienteNuevoId);
  assert.equal(detalle.data.pedido.cliente_documento, 'TST-001');
  assert.equal(detalle.data.pedido.cliente, 'Cliente Prueba Editado');
  assert.equal(detalle.data.pedido.cliente_email, 'editado@example.com');
  assert.equal(detalle.data.pedido.cliente_telefono, null);
  assert.equal(detalle.data.pedido.cliente_direccion, null);
  assert.equal(detalle.data.pedido.estado, 'PENDIENTE');
  assert.equal(detalle.data.pedido.notas, 'Pedido de prueba');
  assert.equal(detalle.data.pedido.motivo_cancelacion, null);
  assert.equal(detalle.data.pedido.metodo_pago, null);
  assert.equal(detalle.data.pedido.estado_pago, null);
  assert.equal(detalle.data.pedido.creado_por, config.dbUser);
  assert.equal(detalle.data.pedido.num_lineas, 2);
  assert.equal(detalle.data.pedido.unidades, 4);
  assert.equal(centavos(detalle.data.pedido.subtotal), centavos(220));
  assert.equal(centavos(detalle.data.pedido.impuesto), centavos(35.2));
  assert.equal(centavos(detalle.data.pedido.total), centavos(255.2));
  assert.ok(!Number.isNaN(Date.parse(detalle.data.pedido.fecha_pedido)));
  assert.equal(detalle.data.pedido.fecha_confirmacion, null);
  assert.equal(detalle.data.pedido.fecha_pago, null);
  assert.equal(detalle.data.pedido.fecha_envio, null);
  assert.equal(detalle.data.pedido.fecha_entrega, null);

  assert.equal(detalle.data.detalle.length, 2);
  assert.deepEqual(detalle.data.detalle[0], {
    id_detalle: detalle1Id,
    id_producto: p1,
    sku: 'TST-001',
    nombre: 'Producto de prueba editado',
    cantidad: 2,
    precio_unitario: 180,
    descuento_pct: 50,
    subtotal: 180,
    stock_disponible: 12,
    stock_actual: 12,
  });
  assert.equal(detalle.data.detalle[1].id_detalle, detalle2Id);
  assert.equal(detalle.data.detalle[1].id_producto, p2);
  assert.equal(detalle.data.detalle[1].sku, 'TST-002');
  assert.equal(detalle.data.detalle[1].cantidad, 2);
  assert.equal(detalle.data.detalle[1].precio_unitario, 20);
  assert.equal(detalle.data.detalle[1].descuento_pct, 0);
  assert.equal(centavos(detalle.data.detalle[1].subtotal), centavos(40));
  assert.equal(detalle.data.detalle[1].stock_disponible, 5);
  assert.equal(detalle.data.detalle[1].stock_actual, 5);
  assert.equal(detalle.data.pago, null);
  assert.deepEqual(detalle.data.movimientos, []);

  // Confirmar: verifica reserva de stock
  const conf = await api('POST', `/api/pedidos/${pedidoCicloId}/confirmar`);
  assert.equal(conf.status, 200, JSON.stringify(conf.data));
  assert.deepEqual(conf.data, { ok: true, id_pedido: pedidoCicloId, estado: 'CONFIRMADO' });
  let prod1 = await obtenerProductoPorSku('TST-001');
  let prod2 = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([prod1.stock_actual, prod1.stock_reservado, prod1.stock_disponible], [12, 2, 10]);
  assert.deepEqual([prod2.stock_actual, prod2.stock_reservado, prod2.stock_disponible], [5, 2, 3]);
  detalle = await api('GET', `/api/pedidos/${pedidoCicloId}`);
  assert.equal(detalle.data.pedido.estado, 'CONFIRMADO');
  assert.ok(detalle.data.pedido.fecha_confirmacion);

  // En CONFIRMADO ya no se pueden modificar líneas
  esperarError(await api('POST', `/api/pedidos/${pedidoCicloId}/detalle`, { id_producto: 1, cantidad: 1 }), 400, /PENDIENTE/);
  esperarError(await api('PUT', `/api/pedidos/${pedidoCicloId}/detalle/${detalle1Id}`, { cantidad: 1 }), 400, /PENDIENTE/);
  esperarError(await api('DELETE', `/api/pedidos/${pedidoCicloId}/detalle/${detalle1Id}`), 400, /PENDIENTE/);
  assert.equal((await api('GET', `/api/pedidos/${pedidoCicloId}`)).data.detalle.length, 2);

  // Pago: método inválido no cambia el estado
  esperarError(await api('POST', `/api/pedidos/${pedidoCicloId}/pago`, { metodo: 'BITCOIN' }), 400, /método de pago/i);
  esperarError(await api('POST', `/api/pedidos/${pedidoCicloId}/pago`, {}), 400);
  detalle = await api('GET', `/api/pedidos/${pedidoCicloId}`);
  assert.equal(detalle.data.pedido.estado, 'CONFIRMADO');
  assert.equal(detalle.data.pago, null);

  // Pago válido
  const pago = await api('POST', `/api/pedidos/${pedidoCicloId}/pago`, { metodo: 'TARJETA', referencia: 'TEST-AUTH-1' });
  assert.equal(pago.status, 200, JSON.stringify(pago.data));
  assert.deepEqual(pago.data, { ok: true, id_pedido: pedidoCicloId, estado: 'PAGADO' });
  detalle = await api('GET', `/api/pedidos/${pedidoCicloId}`);
  assert.equal(detalle.data.pedido.estado, 'PAGADO');
  assert.equal(detalle.data.pedido.metodo_pago, 'TARJETA');
  assert.equal(detalle.data.pedido.estado_pago, 'APLICADO');
  assert.ok(detalle.data.pedido.fecha_pago);
  assert.ok(detalle.data.pago, 'Debe existir el pago');
  assert.equal(typeof detalle.data.pago.id_pago, 'number');
  assert.equal(centavos(detalle.data.pago.monto), centavos(255.2));
  assert.equal(detalle.data.pago.metodo, 'TARJETA');
  assert.equal(detalle.data.pago.referencia, 'TEST-AUTH-1');
  assert.equal(detalle.data.pago.estado, 'APLICADO');
  assert.ok(!Number.isNaN(Date.parse(detalle.data.pago.fecha_pago)));
  // La reserva se mantiene
  prod1 = await obtenerProductoPorSku('TST-001');
  prod2 = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([prod1.stock_actual, prod1.stock_reservado], [12, 2]);
  assert.deepEqual([prod2.stock_actual, prod2.stock_reservado], [5, 2]);

  // Enviar: descuenta stock físico y libera reserva; genera kardex SALIDA
  const env = await api('POST', `/api/pedidos/${pedidoCicloId}/enviar`);
  assert.equal(env.status, 200, JSON.stringify(env.data));
  assert.deepEqual(env.data, { ok: true, id_pedido: pedidoCicloId, estado: 'ENVIADO' });
  prod1 = await obtenerProductoPorSku('TST-001');
  prod2 = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([prod1.stock_actual, prod1.stock_reservado, prod1.stock_disponible], [10, 0, 10]);
  assert.deepEqual([prod2.stock_actual, prod2.stock_reservado, prod2.stock_disponible], [3, 0, 3]);

  detalle = await api('GET', `/api/pedidos/${pedidoCicloId}`);
  assert.equal(detalle.data.pedido.estado, 'ENVIADO');
  assert.ok(detalle.data.pedido.fecha_envio);
  assert.equal(detalle.data.movimientos.length, 2);
  const mov1 = detalle.data.movimientos.find((m) => m.id_producto === p1);
  const mov2 = detalle.data.movimientos.find((m) => m.id_producto === p2);
  assert.ok(mov1 && mov2, 'Deben existir 2 movimientos SALIDA del pedido');
  assert.equal(mov1.tipo, 'SALIDA');
  assert.equal(mov1.cantidad, 2);
  assert.equal(mov1.stock_anterior, 12);
  assert.equal(mov1.stock_nuevo, 10);
  assert.equal(mov1.costo_unitario, 120);
  assert.equal(mov1.id_pedido, pedidoCicloId);
  assert.equal(mov1.motivo, `Envío pedido #${pedidoCicloId}`);
  assert.equal(mov1.referencia, `PED-${pedidoCicloId}`);
  assert.equal(mov1.usuario, config.dbUser);
  assert.equal(mov1.sku, 'TST-001');
  assert.equal(mov2.tipo, 'SALIDA');
  assert.equal(mov2.cantidad, 2);
  assert.equal(mov2.stock_anterior, 5);
  assert.equal(mov2.stock_nuevo, 3);
  assert.equal(mov2.costo_unitario, 10);
  assert.equal(mov2.id_pedido, pedidoCicloId);
  const kardexSalida = await api('GET', `/api/inventario/movimientos?producto=${p1}&tipo=SALIDA`);
  assert.equal(kardexSalida.data[0].id_pedido, pedidoCicloId);
  assert.equal(kardexSalida.data[0].stock_nuevo, 10);

  // Entregar
  const ent = await api('POST', `/api/pedidos/${pedidoCicloId}/entregar`);
  assert.equal(ent.status, 200, JSON.stringify(ent.data));
  assert.deepEqual(ent.data, { ok: true, id_pedido: pedidoCicloId, estado: 'ENTREGADO' });
  detalle = await api('GET', `/api/pedidos/${pedidoCicloId}`);
  assert.equal(detalle.data.pedido.estado, 'ENTREGADO');
  assert.ok(detalle.data.pedido.fecha_entrega);
  assert.equal(detalle.data.pedido.motivo_cancelacion, null);
  assert.equal(detalle.data.pago.estado, 'APLICADO');

  // Un pedido ENTREGADO no se puede cancelar
  const cancelarEntregado = await api('POST', `/api/pedidos/${pedidoCicloId}/cancelar`, { motivo: 'Ya no quiero' });
  esperarError(cancelarEntregado, 400, /No se puede cancelar un pedido en estado ENTREGADO/);
  detalle = await api('GET', `/api/pedidos/${pedidoCicloId}`);
  assert.equal(detalle.data.pedido.estado, 'ENTREGADO');
  assert.equal(detalle.data.pedido.motivo_cancelacion, null);

  // Listados y filtros de pedidos
  const porEstado = await api('GET', '/api/pedidos?estado=ENTREGADO');
  assert.equal(porEstado.status, 200);
  assert.ok(porEstado.data.some((p) => p.id_pedido === pedidoCicloId));
  assert.ok(porEstado.data.some((p) => p.id_pedido === 1));
  assert.ok(porEstado.data.every((p) => p.estado === 'ENTREGADO'));
  const porQ = await api('GET', '/api/pedidos?q=cliente%20prueba');
  assert.ok(porQ.data.some((p) => p.id_pedido === pedidoCicloId));
  const porDoc = await api('GET', '/api/pedidos?q=CLI-001');
  assert.ok(porDoc.data.some((p) => p.id_pedido === 1));
  const porId = await api('GET', `/api/pedidos?q=${pedidoCicloId}`);
  assert.ok(porId.data.some((p) => p.id_pedido === pedidoCicloId));
  esperarError(await api('GET', '/api/pedidos?estado=VOLANDO'), 400, /estado/i);
  const todos = await api('GET', '/api/pedidos');
  assert.equal(todos.status, 200);
  assert.equal(todos.data.length, 7);
  assert.equal(todos.data[0].id_pedido, pedidoCicloId, 'Orden: fecha_pedido DESC, id_pedido DESC');
  for (let i = 1; i < todos.data.length; i += 1) {
    assert.ok(todos.data[i - 1].id_pedido > todos.data[i].id_pedido);
  }
  esperarError(await api('GET', '/api/pedidos/999999'), 404, /no encontrado/i);
  esperarError(await api('GET', '/api/pedidos/abc'), 400);
});

// ================================================================================
// 7. STOCK INSUFICIENTE AL CONFIRMAR
// ================================================================================
test('07 · stock insuficiente al confirmar: 400 y el pedido sigue PENDIENTE sin reservas', async () => {
  const p2 = productoSinProveedorId; // TST-002: stock 3, reservado 0
  const antes = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([antes.stock_actual, antes.stock_reservado, antes.stock_disponible], [3, 0, 3]);

  pedidoSinStockId = await crearPedido(clienteNuevoId, 'Pedido sin stock suficiente');
  const linea = await agregarLinea(pedidoSinStockId, p2, 4, 0); // 4 > disponible 3
  assert.equal(centavos(linea.subtotal), centavos(80));

  const conf = await api('POST', `/api/pedidos/${pedidoSinStockId}/confirmar`);
  esperarError(conf, 400, /Stock insuficiente para Producto mínimo/);
  assert.match(conf.data.error, /disponible 3/);
  assert.match(conf.data.error, /requerido 4/);

  const detalle = await api('GET', `/api/pedidos/${pedidoSinStockId}`);
  assert.equal(detalle.data.pedido.estado, 'PENDIENTE');
  assert.equal(detalle.data.pedido.fecha_confirmacion, null);
  assert.equal(detalle.data.pedido.fecha_pago, null);
  assert.equal(detalle.data.detalle.length, 1);
  assert.equal(detalle.data.detalle[0].cantidad, 4);

  const despues = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([despues.stock_actual, despues.stock_reservado, despues.stock_disponible], [3, 0, 3]);

  // Cancelar un pedido PENDIENTE (sin pago) no toca stock ni pagos
  const canc = await api('POST', `/api/pedidos/${pedidoSinStockId}/cancelar`, { motivo: 'Sin stock suficiente' });
  assert.equal(canc.status, 200, JSON.stringify(canc.data));
  assert.deepEqual(canc.data, { ok: true, id_pedido: pedidoSinStockId, estado: 'CANCELADO' });
  const detalleCanc = await api('GET', `/api/pedidos/${pedidoSinStockId}`);
  assert.equal(detalleCanc.data.pedido.estado, 'CANCELADO');
  assert.equal(detalleCanc.data.pedido.motivo_cancelacion, 'Sin stock suficiente');
  assert.equal(detalleCanc.data.pedido.fecha_confirmacion, null);
  assert.equal(detalleCanc.data.pago, null);
  const trasCancel = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([trasCancel.stock_actual, trasCancel.stock_reservado], [3, 0]);
});

// ================================================================================
// 8. CANCELACIONES: PENDIENTE, CONFIRMADO (LIBERA RESERVA) Y PAGADO (REEMBOLSO)
// ================================================================================
test('08 · cancelaciones: PENDIENTE, CONFIRMADO libera reserva y PAGADO libera reserva + reembolsa pago', async () => {
  const p2 = productoSinProveedorId; // TST-002: stock 3, reservado 0

  // --- CONFIRMADO ---
  const idConf = await crearPedido(clienteNuevoId, 'Para cancelar en CONFIRMADO');
  await agregarLinea(idConf, p2, 2, 0); // 40 + IVA 6.40 = 46.40
  const conf = await api('POST', `/api/pedidos/${idConf}/confirmar`);
  assert.equal(conf.status, 200, JSON.stringify(conf.data));
  let p = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([p.stock_actual, p.stock_reservado, p.stock_disponible], [3, 2, 1]);

  // Motivo obligatorio
  esperarError(await api('POST', `/api/pedidos/${idConf}/cancelar`, {}), 400, /motivo/);
  esperarError(await api('POST', `/api/pedidos/${idConf}/cancelar`, { motivo: '   ' }), 400, /motivo/);
  esperarError(await api('POST', `/api/pedidos/${idConf}/cancelar`, { motivo: 'm'.repeat(301) }), 400, /motivo/);
  // Sigue CONFIRMADO con la reserva intacta
  let det = await api('GET', `/api/pedidos/${idConf}`);
  assert.equal(det.data.pedido.estado, 'CONFIRMADO');
  p = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([p.stock_actual, p.stock_reservado], [3, 2]);

  const cancConf = await api('POST', `/api/pedidos/${idConf}/cancelar`, { motivo: 'Cancelado en confirmado' });
  assert.equal(cancConf.status, 200, JSON.stringify(cancConf.data));
  assert.deepEqual(cancConf.data, { ok: true, id_pedido: idConf, estado: 'CANCELADO' });
  p = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([p.stock_actual, p.stock_reservado, p.stock_disponible], [3, 0, 3]);
  det = await api('GET', `/api/pedidos/${idConf}`);
  assert.equal(det.data.pedido.estado, 'CANCELADO');
  assert.equal(det.data.pedido.motivo_cancelacion, 'Cancelado en confirmado');
  assert.equal(det.data.pedido.fecha_confirmacion !== null, true);
  assert.equal(det.data.pago, null);
  assert.equal(det.data.pedido.metodo_pago, null);
  assert.equal(det.data.pedido.estado_pago, null);

  // --- PAGADO ---
  const idPag = await crearPedido(clienteNuevoId, 'Para cancelar en PAGADO');
  await agregarLinea(idPag, p2, 3, 0); // 60 + IVA 9.60 = 69.60
  assert.equal((await api('POST', `/api/pedidos/${idPag}/confirmar`)).status, 200);
  p = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([p.stock_actual, p.stock_reservado, p.stock_disponible], [3, 3, 0]);
  // Con todo reservado no se pueden hacer salidas físicas
  esperarError(await api('POST', '/api/inventario/salidas', { id_producto: p2, cantidad: 1 }), 400, /Stock disponible insuficiente/);
  assert.equal((await api('POST', `/api/pedidos/${idPag}/pago`, { metodo: 'EFECTIVO', referencia: 'CAJA-TEST' })).status, 200);
  det = await api('GET', `/api/pedidos/${idPag}`);
  assert.equal(det.data.pedido.estado, 'PAGADO');
  assert.equal(det.data.pago.estado, 'APLICADO');
  assert.equal(centavos(det.data.pago.monto), centavos(69.6));

  const cancPag = await api('POST', `/api/pedidos/${idPag}/cancelar`, { motivo: 'Cancelado pagado' });
  assert.equal(cancPag.status, 200, JSON.stringify(cancPag.data));
  assert.deepEqual(cancPag.data, { ok: true, id_pedido: idPag, estado: 'CANCELADO' });
  p = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([p.stock_actual, p.stock_reservado, p.stock_disponible], [3, 0, 3]);
  det = await api('GET', `/api/pedidos/${idPag}`);
  assert.equal(det.data.pedido.estado, 'CANCELADO');
  assert.equal(det.data.pedido.motivo_cancelacion, 'Cancelado pagado');
  assert.equal(det.data.pedido.estado_pago, 'REEMBOLSADO');
  assert.equal(det.data.pedido.metodo_pago, 'EFECTIVO');
  assert.ok(det.data.pago, 'El pago debe seguir existiendo como reembolsado');
  assert.equal(det.data.pago.estado, 'REEMBOLSADO');
  assert.equal(centavos(det.data.pago.monto), centavos(69.6));
  assert.equal(det.data.movimientos.length, 0, 'Un pedido cancelado antes de enviar no genera SALIDA');

  // Cancelar dos veces -> 400
  esperarError(await api('POST', `/api/pedidos/${idPag}/cancelar`, { motivo: 'Otra vez' }), 400, /cancelado/i);

  // --- ENVIADO y CANCELADO del seed ---
  esperarError(await api('POST', '/api/pedidos/2/cancelar', { motivo: 'Intento' }), 400, /No se puede cancelar un pedido en estado ENVIADO/);
  esperarError(await api('POST', '/api/pedidos/6/cancelar', { motivo: 'Intento' }), 400, /cancelado/i);
  // El pedido ENVIADO del seed conserva su pago aplicado y su reserva liberada
  const seedEnviado = await api('GET', '/api/pedidos/2');
  assert.equal(seedEnviado.data.pedido.estado, 'ENVIADO');
  assert.equal(seedEnviado.data.pago.estado, 'APLICADO');
  assert.equal(seedEnviado.data.movimientos.length, 2);
});

// ================================================================================
// 9. TRANSICIONES INVÁLIDAS Y VALIDACIONES DE PEDIDOS
// ================================================================================
test('09 · transiciones inválidas, pedidos inexistentes y validaciones de detalle', async () => {
  const p2 = productoSinProveedorId; // TST-002: stock 3, reservado 0

  // Pedido vacío: no se puede confirmar; transiciones fuera de orden -> 400
  const idVacio = await crearPedido(clienteNuevoId, 'Pedido vacío');
  esperarError(await api('POST', `/api/pedidos/${idVacio}/confirmar`), 400, /no tiene líneas/);
  esperarError(await api('POST', `/api/pedidos/${idVacio}/pago`, { metodo: 'EFECTIVO' }), 400, /CONFIRMADO/);
  esperarError(await api('POST', `/api/pedidos/${idVacio}/enviar`), 400, /PAGADO/);
  esperarError(await api('POST', `/api/pedidos/${idVacio}/entregar`), 400, /ENVIADO/);
  const cancVacio = await api('POST', `/api/pedidos/${idVacio}/cancelar`, { motivo: 'Pedido vacío de prueba' });
  assert.equal(cancVacio.status, 200);
  assert.equal((await api('GET', `/api/pedidos/${idVacio}`)).data.pedido.estado, 'CANCELADO');

  // Pedido que recorre todas las transiciones con intentos inválidos en cada etapa
  const idTrans = await crearPedido(clienteNuevoId, 'Pedido de transiciones');
  await agregarLinea(idTrans, p2, 1, 0); // 20 + 3.20 = 23.20
  assert.equal((await api('POST', `/api/pedidos/${idTrans}/confirmar`)).status, 200);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/confirmar`), 400, /Solo se pueden confirmar pedidos en estado PENDIENTE/);
  assert.match((await api('POST', `/api/pedidos/${idTrans}/confirmar`)).data.error, /estado actual: CONFIRMADO/);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/entregar`), 400, /ENVIADO/);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/enviar`), 400, /PAGADO/);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/pago`, { metodo: 'BITCOIN' }), 400, /método de pago/i);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/pago`, { metodo: '' }), 400);
  assert.equal((await api('POST', `/api/pedidos/${idTrans}/pago`, { metodo: 'TARJETA', referencia: 'T-2' })).status, 200);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/pago`, { metodo: 'EFECTIVO' }), 400, /CONFIRMADO/);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/confirmar`), 400, /PENDIENTE/);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/entregar`), 400, /ENVIADO/);
  assert.equal((await api('POST', `/api/pedidos/${idTrans}/enviar`)).status, 200);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/enviar`), 400, /PAGADO/);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/cancelar`, { motivo: 'Tarde' }), 400, /ENVIADO/);
  assert.equal((await api('POST', `/api/pedidos/${idTrans}/entregar`)).status, 200);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/entregar`), 400, /ENVIADO/);
  esperarError(await api('POST', `/api/pedidos/${idTrans}/cancelar`, { motivo: 'Tarde' }), 400, /ENTREGADO/);
  const detTrans = await api('GET', `/api/pedidos/${idTrans}`);
  assert.equal(detTrans.data.pedido.estado, 'ENTREGADO');
  assert.equal(detTrans.data.pago.estado, 'APLICADO');
  // p2: 3 -> 2 (salió 1 unidad)
  const p2Tras = await obtenerProductoPorSku('TST-002');
  assert.deepEqual([p2Tras.stock_actual, p2Tras.stock_reservado, p2Tras.stock_disponible], [2, 0, 2]);

  // Pedido inexistente
  for (const accion of ['confirmar', 'enviar', 'entregar']) {
    esperarError(await api('POST', `/api/pedidos/999999/${accion}`), 400, /El pedido no existe/);
  }
  esperarError(await api('POST', '/api/pedidos/999999/pago', { metodo: 'EFECTIVO' }), 400, /El pedido no existe/);
  esperarError(await api('POST', '/api/pedidos/999999/cancelar', { motivo: 'x' }), 400, /El pedido no existe/);
  esperarError(await api('GET', '/api/pedidos/999999'), 404);

  // Validaciones de creación de pedido
  esperarError(await api('POST', '/api/pedidos', {}), 400, /id_cliente/);
  esperarError(await api('POST', '/api/pedidos', { id_cliente: 'abc' }), 400);
  esperarError(await api('POST', '/api/pedidos', { id_cliente: 999999 }), 400, /cliente no existe/);
  esperarError(await api('POST', '/api/pedidos', { id_cliente: clienteNuevoId, notas: 'x'.repeat(401) }), 400, /notas/);

  // Validaciones de detalle
  const idVal = await crearPedido(clienteNuevoId, 'Pedido de validaciones');
  esperarError(await api('POST', `/api/pedidos/${idVal}/detalle`, { cantidad: 1 }), 400, /id_producto/);
  esperarError(await api('POST', `/api/pedidos/${idVal}/detalle`, { id_producto: p2, cantidad: 0 }), 400);
  esperarError(await api('POST', `/api/pedidos/${idVal}/detalle`, { id_producto: p2, cantidad: 1.5 }), 400);
  esperarError(await api('POST', `/api/pedidos/${idVal}/detalle`, { id_producto: p2, cantidad: -2 }), 400);
  esperarError(await api('POST', `/api/pedidos/${idVal}/detalle`, { id_producto: p2, cantidad: 1, descuento_pct: 101 }), 400);
  esperarError(await api('POST', `/api/pedidos/${idVal}/detalle`, { id_producto: p2, cantidad: 1, descuento_pct: -1 }), 400);
  esperarError(await api('POST', `/api/pedidos/${idVal}/detalle`, { id_producto: 999999, cantidad: 1 }), 400, /producto no existe/);
  const lineaVal = await agregarLinea(idVal, p2, 1, 0);
  assert.equal(centavos(lineaVal.subtotal), centavos(20));
  assert.equal(centavos(lineaVal.impuesto), centavos(3.2));
  assert.equal(centavos(lineaVal.total), centavos(23.2));
  esperarError(await api('PUT', `/api/pedidos/${idVal}/detalle/${lineaVal.id_detalle}`, { cantidad: 0 }), 400);
  esperarError(await api('PUT', `/api/pedidos/${idVal}/detalle/${lineaVal.id_detalle}`, { cantidad: 1, descuento_pct: 200 }), 400);
  esperarError(await api('PUT', `/api/pedidos/${idVal}/detalle/999999`, { cantidad: 1 }), 400, /línea del pedido no existe/);
  // Una línea de otro pedido no se puede modificar desde este pedido
  esperarError(await api('PUT', `/api/pedidos/${idVal}/detalle/${detalle1Id}`, { cantidad: 1 }), 400, /línea del pedido no existe/);
  esperarError(await api('DELETE', `/api/pedidos/${idVal}/detalle/999999`), 400, /línea del pedido no existe/);
  // Línea con descuento válido
  const actVal = await api('PUT', `/api/pedidos/${idVal}/detalle/${lineaVal.id_detalle}`, { cantidad: 2, descuento_pct: 25 });
  assert.equal(actVal.status, 200, JSON.stringify(actVal.data));
  assert.equal(centavos(actVal.data.subtotal), centavos(30));
  assert.equal(centavos(actVal.data.impuesto), centavos(4.8));
  assert.equal(centavos(actVal.data.total), centavos(34.8));
  assert.equal((await api('POST', `/api/pedidos/${idVal}/cancelar`, { motivo: 'Limpieza de validaciones' })).status, 200);

  // Cliente inactivo: no se puede crear pedido; se reactiva después
  const off = await api('PUT', `/api/clientes/${clienteNuevoId}/estado`, { activo: false });
  assert.equal(off.status, 200, JSON.stringify(off.data));
  esperarError(await api('POST', '/api/pedidos', { id_cliente: clienteNuevoId, notas: 'Cliente inactivo' }), 400, /inactivo/);
  assert.equal((await api('PUT', `/api/clientes/${clienteNuevoId}/estado`, { activo: true })).status, 200);

  // Producto inactivo: no se puede agregar a un pedido
  const prodOff = await api('PUT', `/api/productos/${p2}/estado`, { activo: false });
  assert.equal(prodOff.status, 200, JSON.stringify(prodOff.data));
  const idInact = await crearPedido(clienteNuevoId, 'Pedido con producto inactivo');
  esperarError(await api('POST', `/api/pedidos/${idInact}/detalle`, { id_producto: p2, cantidad: 1 }), 400, /inactivo/);
  assert.equal((await api('POST', `/api/pedidos/${idInact}/cancelar`, { motivo: 'Producto inactivo' })).status, 200);
  assert.equal((await api('PUT', `/api/productos/${p2}/estado`, { activo: true })).status, 200);

  // Integridad: pedidos con detalle no pueden quedar en PENDIENTE con stock reservado; estado final de p2
  const p2Fin = await obtenerProductoPorSku('TST-002');
  assert.equal(p2Fin.stock_actual, 2);
  assert.equal(p2Fin.stock_reservado, 0);
  assert.equal(p2Fin.activo, true);
});

// ================================================================================
// INVARIANTES CONTABLES Y DE STOCK (consultas SQL directas, sin pasar por la API)
// ================================================================================
async function verificarInvariantes(etiqueta = '') {
  const ctx = etiqueta ? ` [${etiqueta}]` : '';

  // 1) stock_actual = neto del kardex por producto; 0 <= stock_reservado <= stock_actual
  const stock = await sql(
    `SELECT p.id_producto, p.stock_actual, p.stock_reservado,
            NVL((SELECT SUM(CASE m.tipo
                              WHEN 'ENTRADA' THEN m.cantidad
                              WHEN 'AJUSTE_POS' THEN m.cantidad
                              WHEN 'SALIDA' THEN -m.cantidad
                              WHEN 'AJUSTE_NEG' THEN -m.cantidad
                              ELSE 0 END)
                   FROM inventario_movimientos m
                  WHERE m.id_producto = p.id_producto), 0) AS neto
       FROM productos p
      ORDER BY p.id_producto`
  );
  assert.ok(stock.length > 0, `Sin productos${ctx}`);
  for (const p of stock) {
    assert.equal(Number(p.stock_actual), Number(p.neto), `stock_actual (${p.stock_actual}) != neto del kardex (${p.neto}) en producto ${p.id_producto}${ctx}`);
    assert.ok(Number(p.stock_reservado) >= 0, `stock_reservado negativo en producto ${p.id_producto}${ctx}`);
    assert.ok(Number(p.stock_reservado) <= Number(p.stock_actual), `stock_reservado > stock_actual en producto ${p.id_producto}${ctx}`);
  }

  // 2) stock_reservado = suma de cantidades de pedidos CONFIRMADO/PAGADO
  const reservas = await sql(
    `SELECT p.id_producto, p.stock_reservado,
            NVL((SELECT SUM(d.cantidad)
                   FROM detalle_pedido d
                   JOIN pedidos pe ON pe.id_pedido = d.id_pedido
                  WHERE d.id_producto = p.id_producto
                    AND pe.estado IN ('CONFIRMADO', 'PAGADO')), 0) AS reservado
       FROM productos p
      ORDER BY p.id_producto`
  );
  for (const r of reservas) {
    assert.equal(Number(r.stock_reservado), Number(r.reservado), `stock_reservado (${r.stock_reservado}) != reservado por pedidos (${r.reservado}) en producto ${r.id_producto}${ctx}`);
  }

  // 3) Totales de cada pedido cuadran con su detalle (subtotal, IVA 16%, total) y subtotales de línea
  const pedidos = await sql(
    `SELECT pe.id_pedido, pe.estado, pe.subtotal, pe.impuesto, pe.total,
            NVL((SELECT ROUND(SUM(d.subtotal), 2) FROM detalle_pedido d WHERE d.id_pedido = pe.id_pedido), 0) AS subtotal_detalle,
            (SELECT COUNT(*) FROM detalle_pedido d WHERE d.id_pedido = pe.id_pedido) AS lineas
       FROM pedidos pe
      ORDER BY pe.id_pedido`
  );
  for (const p of pedidos) {
    assert.equal(centavos(p.subtotal), centavos(p.subtotal_detalle), `subtotal del pedido ${p.id_pedido} no cuadra con su detalle${ctx}`);
    assert.equal(centavos(p.impuesto), centavos(redondear2(Number(p.subtotal) * 0.16)), `impuesto del pedido ${p.id_pedido} no es 16% del subtotal${ctx}`);
    assert.equal(centavos(p.total), centavos(p.subtotal) + centavos(p.impuesto), `total del pedido ${p.id_pedido} != subtotal + impuesto${ctx}`);
    if (['PAGADO', 'ENVIADO', 'ENTREGADO'].includes(p.estado)) {
      assert.ok(Number(p.lineas) > 0, `El pedido ${p.id_pedido} en estado ${p.estado} no tiene líneas${ctx}`);
    }
  }
  const detalles = await sql(
    `SELECT id_detalle, id_pedido, cantidad, precio_unitario, descuento_pct, subtotal,
            ROUND(cantidad * precio_unitario * (1 - descuento_pct / 100), 2) AS subtotal_calculado
       FROM detalle_pedido
      ORDER BY id_detalle`
  );
  for (const d of detalles) {
    assert.ok(Number(d.cantidad) > 0, `cantidad no positiva en detalle ${d.id_detalle}${ctx}`);
    assert.ok(Number(d.descuento_pct) >= 0 && Number(d.descuento_pct) <= 100, `descuento fuera de rango en detalle ${d.id_detalle}${ctx}`);
    assert.equal(centavos(d.subtotal), centavos(d.subtotal_calculado), `subtotal de línea ${d.id_detalle} no cuadra${ctx}`);
  }

  // 4) Pagos coherentes con el estado de cada pedido
  const pagos = await sql(
    `SELECT pe.id_pedido, pe.estado, pe.total, pe.motivo_cancelacion,
            pg.id_pago, pg.monto, pg.estado AS estado_pago
       FROM pedidos pe
       LEFT JOIN pagos pg ON pg.id_pedido = pe.id_pedido
      ORDER BY pe.id_pedido`
  );
  for (const p of pagos) {
    if (['PAGADO', 'ENVIADO', 'ENTREGADO'].includes(p.estado)) {
      assert.ok(p.id_pago !== null, `Pedido ${p.id_pedido} en ${p.estado} sin pago${ctx}`);
      assert.equal(p.estado_pago, 'APLICADO', `Pago del pedido ${p.id_pedido} debe estar APLICADO${ctx}`);
      assert.equal(centavos(p.monto), centavos(p.total), `Monto del pago no coincide con el total del pedido ${p.id_pedido}${ctx}`);
    } else if (p.estado === 'CANCELADO') {
      if (p.id_pago !== null) {
        assert.equal(p.estado_pago, 'REEMBOLSADO', `Pago del pedido cancelado ${p.id_pedido} debe estar REEMBOLSADO${ctx}`);
      }
      assert.ok(p.motivo_cancelacion && String(p.motivo_cancelacion).trim().length > 0, `Pedido cancelado ${p.id_pedido} sin motivo${ctx}`);
    } else {
      assert.equal(p.id_pago, null, `Pedido ${p.id_pedido} en ${p.estado} no debe tener pago${ctx}`);
    }
  }
  const pagosDuplicados = await sql('SELECT id_pedido, COUNT(*) AS n FROM pagos GROUP BY id_pedido HAVING COUNT(*) > 1');
  assert.equal(pagosDuplicados.length, 0, `Hay pedidos con más de un pago${ctx}`);

  // 5) Continuidad del kardex: stock_anterior = stock_nuevo previo; primer movimiento parte de 0
  const movimientos = await sql(
    `SELECT id_movimiento, id_producto, tipo, cantidad, stock_anterior, stock_nuevo
       FROM inventario_movimientos
      ORDER BY id_producto, id_movimiento`
  );
  const ultimoStock = new Map();
  for (const m of movimientos) {
    const anteriorEsperado = ultimoStock.has(Number(m.id_producto)) ? ultimoStock.get(Number(m.id_producto)) : 0;
    assert.equal(Number(m.stock_anterior), anteriorEsperado, `Kardex discontinuo en movimiento ${m.id_movimiento} (producto ${m.id_producto})${ctx}`);
    assert.ok(Number(m.cantidad) > 0, `Movimiento ${m.id_movimiento} con cantidad no positiva${ctx}`);
    const signo = m.tipo === 'ENTRADA' || m.tipo === 'AJUSTE_POS' ? 1 : -1;
    assert.equal(Number(m.stock_nuevo), anteriorEsperado + signo * Number(m.cantidad), `stock_nuevo inconsistente en movimiento ${m.id_movimiento}${ctx}`);
    ultimoStock.set(Number(m.id_producto), Number(m.stock_nuevo));
  }
  for (const p of stock) {
    const finalKardex = ultimoStock.get(Number(p.id_producto)) ?? 0;
    assert.equal(finalKardex, Number(p.stock_actual), `El último stock_nuevo del kardex (${finalKardex}) != stock_actual (${p.stock_actual}) en producto ${p.id_producto}${ctx}`);
  }

  // 6) Movimientos SALIDA de pedidos: solo para pedidos ENVIADO/ENTREGADO y con id_pedido coherente
  const salidasPedido = await sql(
    `SELECT m.id_movimiento, m.id_pedido, m.tipo, m.referencia, pe.estado
       FROM inventario_movimientos m
       JOIN pedidos pe ON pe.id_pedido = m.id_pedido
      WHERE m.id_pedido IS NOT NULL`
  );
  for (const s of salidasPedido) {
    assert.equal(s.tipo, 'SALIDA', `Movimiento de pedido ${s.id_movimiento} debe ser SALIDA${ctx}`);
    assert.ok(['ENVIADO', 'ENTREGADO'].includes(s.estado), `Pedido ${s.id_pedido} con movimiento de salida en estado ${s.estado}${ctx}`);
    assert.equal(s.referencia, `PED-${s.id_pedido}`, `Referencia del movimiento ${s.id_movimiento} incorrecta${ctx}`);
  }
}

// ================================================================================
// 10. REPORTES
// ================================================================================
test('10 · reportes: ventas por producto (con/sin fechas), pedidos por estado e inventario por categoría', async () => {
  // --- Ventas por producto sin fechas: comparar contra agregación directa ---
  const ventas = await api('GET', '/api/reportes/ventas-por-producto');
  assert.equal(ventas.status, 200, JSON.stringify(ventas.data));
  const ventasEsperadas = await sql(
    `SELECT d.id_producto, p.sku, p.nombre AS producto, c.nombre AS categoria,
            SUM(d.cantidad) AS unidades_vendidas,
            ROUND(SUM(d.subtotal), 2) AS ingresos,
            ROUND(SUM(d.cantidad * p.precio_compra), 2) AS costo_estimado,
            ROUND(SUM(d.subtotal) - SUM(d.cantidad * p.precio_compra), 2) AS utilidad_estimada
       FROM detalle_pedido d
       JOIN pedidos pe ON pe.id_pedido = d.id_pedido
       JOIN productos p ON p.id_producto = d.id_producto
       JOIN categorias c ON c.id_categoria = p.id_categoria
      WHERE pe.estado IN ('ENVIADO', 'ENTREGADO')
      GROUP BY d.id_producto, p.sku, p.nombre, c.nombre
      ORDER BY ingresos DESC, producto`
  );
  assert.equal(ventas.data.length, ventasEsperadas.length);
  assert.equal(ventas.data.length, 6, 'Seed (4 productos vendidos: KB-001, MS-002, SSD-005, USB-006) + TST-001 + TST-002');
  for (let i = 0; i < ventasEsperadas.length; i += 1) {
    const a = ventas.data[i];
    const b = ventasEsperadas[i];
    assert.equal(a.id_producto, Number(b.id_producto));
    assert.equal(a.sku, b.sku);
    assert.equal(a.producto, b.producto);
    assert.equal(a.categoria, b.categoria);
    assert.equal(a.unidades_vendidas, Number(b.unidades_vendidas));
    assert.equal(centavos(a.ingresos), centavos(b.ingresos));
    assert.equal(centavos(a.costo_estimado), centavos(b.costo_estimado));
    assert.equal(centavos(a.utilidad_estimada), centavos(b.utilidad_estimada));
    if (i > 0) assert.ok(ventas.data[i - 1].ingresos >= a.ingresos, 'Debe estar ordenado por ingresos DESC');
  }
  const filaP1 = ventas.data.find((v) => v.sku === 'TST-001');
  assert.ok(filaP1, 'TST-001 debe aparecer en ventas por producto');
  assert.equal(filaP1.unidades_vendidas, 2);
  assert.equal(centavos(filaP1.ingresos), centavos(180));
  assert.equal(centavos(filaP1.costo_estimado), centavos(240));
  assert.equal(centavos(filaP1.utilidad_estimada), centavos(-60));
  assert.equal(filaP1.categoria, 'Almacenamiento');
  const filaP2 = ventas.data.find((v) => v.sku === 'TST-002');
  assert.ok(filaP2, 'TST-002 debe aparecer en ventas por producto');
  assert.equal(filaP2.unidades_vendidas, 3);
  assert.equal(centavos(filaP2.ingresos), centavos(60));
  assert.equal(centavos(filaP2.costo_estimado), centavos(30));
  assert.equal(centavos(filaP2.utilidad_estimada), centavos(30));
  const filaKb = ventas.data.find((v) => v.sku === 'KB-001');
  assert.ok(filaKb);
  assert.equal(filaKb.unidades_vendidas, 2);
  assert.equal(centavos(filaKb.ingresos), centavos(1798));

  // --- Con fechas amplias (ayer..mañana) debe devolver lo mismo ---
  const hoy = new Date();
  const desde = fechaLocalYYYYMMDD(sumaDias(hoy, -1));
  const hasta = fechaLocalYYYYMMDD(sumaDias(hoy, 1));
  const ventasRango = await api('GET', `/api/reportes/ventas-por-producto?desde=${desde}&hasta=${hasta}`);
  assert.equal(ventasRango.status, 200, JSON.stringify(ventasRango.data));
  assert.equal(ventasRango.data.length, ventas.data.length);
  assert.deepEqual(ventasRango.data.map((v) => v.sku), ventas.data.map((v) => v.sku));
  // Solo desde / solo hasta
  const soloDesde = await api('GET', `/api/reportes/ventas-por-producto?desde=${desde}`);
  assert.equal(soloDesde.status, 200);
  assert.equal(soloDesde.data.length, ventas.data.length);
  const soloHasta = await api('GET', `/api/reportes/ventas-por-producto?hasta=${hasta}`);
  assert.equal(soloHasta.status, 200);
  assert.equal(soloHasta.data.length, ventas.data.length);

  // --- Rango antiguo sin ventas => arreglo vacío ---
  const vacio = await api('GET', '/api/reportes/ventas-por-producto?desde=2000-01-01&hasta=2000-12-31');
  assert.equal(vacio.status, 200);
  assert.deepEqual(vacio.data, []);

  // --- Fechas inválidas => 400 ---
  esperarError(await api('GET', '/api/reportes/ventas-por-producto?desde=2026-13-01'), 400, /desde/);
  esperarError(await api('GET', '/api/reportes/ventas-por-producto?hasta=2026-02-30'), 400, /hasta/);
  esperarError(await api('GET', '/api/reportes/ventas-por-producto?desde=ayer'), 400, /YYYY-MM-DD/);
  esperarError(await api('GET', '/api/reportes/ventas-por-producto?desde=2026-12-31&hasta=2026-01-01'), 400, /posterior/);

  // --- Pedidos por estado ---
  const porEstado = await api('GET', '/api/reportes/pedidos-por-estado');
  assert.equal(porEstado.status, 200);
  assert.deepEqual(porEstado.data.map((e) => e.estado), ESTADOS_PEDIDO);
  const agregado = await sql('SELECT estado, COUNT(*) AS cantidad, NVL(ROUND(SUM(total), 2), 0) AS monto_total FROM pedidos GROUP BY estado');
  const mapaAgregado = new Map(agregado.map((a) => [a.estado, a]));
  let totalPedidosReporte = 0;
  for (const fila of porEstado.data) {
    assert.equal(typeof fila.cantidad, 'number');
    assert.equal(typeof fila.monto_total, 'number');
    totalPedidosReporte += fila.cantidad;
    const real = mapaAgregado.get(fila.estado);
    assert.equal(fila.cantidad, real ? Number(real.cantidad) : 0, `Cantidad incorrecta en estado ${fila.estado}`);
    assert.equal(centavos(fila.monto_total), real ? centavos(real.monto_total) : 0, `Monto incorrecto en estado ${fila.estado}`);
  }
  const totalPedidosSql = await sqlOne('SELECT COUNT(*) AS n FROM pedidos');
  assert.equal(totalPedidosReporte, Number(totalPedidosSql.n));
  assert.equal(totalPedidosReporte, 14, '6 del seed + 8 creados en las pruebas');
  assert.ok(porEstado.data.every((e) => e.cantidad >= 1), 'Todos los estados deben tener al menos un pedido');

  // --- Inventario por categoría ---
  const inv = await api('GET', '/api/reportes/inventario-por-categoria');
  assert.equal(inv.status, 200);
  const invEsperado = await sql(
    `SELECT c.id_categoria, c.nombre AS categoria,
            COUNT(p.id_producto) AS productos,
            NVL(SUM(p.stock_actual), 0) AS unidades,
            NVL(ROUND(SUM(p.stock_actual * p.precio_compra), 2), 0) AS valor_compra,
            NVL(ROUND(SUM(p.stock_actual * p.precio_venta), 2), 0) AS valor_venta
       FROM categorias c
       LEFT JOIN productos p ON p.id_categoria = c.id_categoria AND p.activo = 'S'
      GROUP BY c.id_categoria, c.nombre
      ORDER BY c.nombre`
  );
  assert.equal(inv.data.length, 4);
  assert.equal(inv.data.length, invEsperado.length);
  for (let i = 0; i < invEsperado.length; i += 1) {
    const a = inv.data[i];
    const b = invEsperado[i];
    assert.equal(a.id_categoria, Number(b.id_categoria));
    assert.equal(a.categoria, b.categoria);
    assert.equal(a.productos, Number(b.productos));
    assert.equal(a.unidades, Number(b.unidades));
    assert.equal(centavos(a.valor_compra), centavos(b.valor_compra));
    assert.equal(centavos(a.valor_venta), centavos(b.valor_venta));
  }
  const alm = inv.data.find((c) => c.categoria === 'Almacenamiento');
  assert.ok(alm);
  assert.equal(alm.productos, 4, 'SSD-005, USB-006, TST-001 y TST-002');
  assert.ok(inv.data.every((c, i) => i === 0 || inv.data[i - 1].categoria.localeCompare(c.categoria, 'es') <= 0));
});

// ================================================================================
// 11. ADMINISTRACIÓN: CONFIRMACIONES, INIT CON ESQUEMA EXISTENTE, ALLOW_DB_INIT=FALSE E INVARIANTES
// ================================================================================
test('11 · admin: confirmaciones inválidas (400), init con esquema listo (409), allowDbInit=false (403) e invariantes finales', async () => {
  // Modo inválido y confirmaciones incorrectas
  esperarError(await api('POST', '/api/admin/inicializar', { modo: 'borrar', confirmacion: 'RESTABLECER' }), 400, /Modo inválido/);
  esperarError(await api('POST', '/api/admin/inicializar', {}), 400, /Modo inválido/);
  esperarError(await api('POST', '/api/admin/inicializar', { modo: 'init' }), 400, /INICIALIZAR/);
  esperarError(await api('POST', '/api/admin/inicializar', { modo: 'init', confirmacion: 'inicializar' }), 400, /INICIALIZAR/);
  esperarError(await api('POST', '/api/admin/inicializar', { modo: 'init', confirmacion: 'INICIALIZAR ' }), 400, /INICIALIZAR/);
  esperarError(await api('POST', '/api/admin/inicializar', { modo: 'init', confirmacion: 'RESTABLECER' }), 400, /INICIALIZAR/);
  esperarError(await api('POST', '/api/admin/inicializar', { modo: 'reset' }), 400, /RESTABLECER/);
  esperarError(await api('POST', '/api/admin/inicializar', { modo: 'reset', confirmacion: 'RESTABLECER ' }), 400, /RESTABLECER/);
  esperarError(await api('POST', '/api/admin/inicializar', { modo: 'reset', confirmacion: 'INICIALIZAR' }), 400, /RESTABLECER/);
  esperarError(await api('POST', '/api/admin/inicializar', { modo: 'reset', confirmacion: 123 }), 400, /RESTABLECER/);

  // Nada de lo anterior debe haber modificado la base
  const antes = await api('GET', '/api/admin/estado');
  assert.equal(antes.status, 200);
  assert.equal(antes.data.esquema_listo, true);
  assert.equal(antes.data.filas.pedidos, 14);
  assert.equal(antes.data.filas.productos, 14);

  // init con esquema ya listo -> 409 con mensaje exacto
  const init = await api('POST', '/api/admin/inicializar', { modo: 'init', confirmacion: 'INICIALIZAR' });
  esperarError(init, 409);
  assert.equal(init.data.error, 'La base de datos ya está inicializada. Usa el modo restablecer si quieres borrarla y recrearla.');
  const despues = await api('GET', '/api/admin/estado');
  assert.equal(despues.data.filas.pedidos, 14);
  assert.equal(despues.data.filas.productos, 14);

  // Segunda app con allowDbInit=false: estado.permitir_inicializacion=false y POST -> 403
  const appSinInit = createApp({ allowDbInit: false, config });
  const srvSinInit = appSinInit.listen(0, '127.0.0.1');
  await once(srvSinInit, 'listening');
  const baseSinInit = `http://127.0.0.1:${srvSinInit.address().port}`;
  try {
    const rEstado = await fetch(`${baseSinInit}/api/admin/estado`);
    assert.equal(rEstado.status, 200);
    const estadoSinInit = await rEstado.json();
    assert.equal(estadoSinInit.permitir_inicializacion, false);
    assert.equal(estadoSinInit.esquema_listo, true);

    const rInit = await fetch(`${baseSinInit}/api/admin/inicializar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modo: 'reset', confirmacion: 'RESTABLECER' }),
    });
    assert.equal(rInit.status, 403);
    const cuerpoInit = await rInit.json();
    assert.equal(cuerpoInit.error, 'La inicialización web está deshabilitada (ALLOW_DB_INIT=false)');
    // La base sigue igual
    const estadoTras403 = await (await fetch(`${baseSinInit}/api/admin/estado`)).json();
    assert.equal(estadoTras403.filas.pedidos, 14);
  } finally {
    await new Promise((resolve) => {
      srvSinInit.close(() => resolve());
      if (typeof srvSinInit.closeAllConnections === 'function') srvSinInit.closeAllConnections();
    });
  }

  // Invariantes contables y de stock sobre todo el estado generado por las pruebas
  await verificarInvariantes('estado con datos de prueba');
});

// ================================================================================
// 12. ADMIN: RESET COMPLETO (RESTABLECER), SEED LIMPIO E INVARIANTES FINALES
// ================================================================================
test('12 · admin reset (RESTABLECER) deja el seed limpio y se verifican invariantes finales', async () => {
  const reset = await api('POST', '/api/admin/inicializar', { modo: 'reset', confirmacion: 'RESTABLECER' });
  assert.equal(reset.status, 200, JSON.stringify(reset.data));
  assert.equal(reset.data.ok, true);
  assert.equal(reset.data.modo, 'reset');
  assert.equal(reset.data.mensaje, 'Base de datos restablecida correctamente');
  assert.equal('pasos' in reset.data.estado, false, 'estado debe tener el mismo shape que GET /api/admin/estado');
  assert.deepEqual(reset.data.estado, {
    esquema_listo: true,
    objetos: { tablas: 8, vistas: 6, packages: 3, package_bodies: 3, secuencias: 8, indices: 11 },
    invalidos: 0,
    faltantes: [],
    total_validos: 28,
    filas: { productos: 12, clientes: 6, pedidos: 6, detalle_pedido: 12, pagos: 4, inventario_movimientos: 16 },
    permitir_inicializacion: true,
  });

  // Estado vía GET y health tras el reset
  const estado = await api('GET', '/api/admin/estado');
  assert.equal(estado.status, 200);
  assert.deepEqual(estado.data, reset.data.estado);
  const salud = await api('GET', '/api/health');
  assert.equal(salud.status, 200);
  assert.equal(salud.data.ok, true);
  assert.equal(salud.data.db.esquema_listo, true);
  assert.equal(salud.data.db.objetos_validos, 28);
  assert.equal(salud.data.db.objetos_invalidos, 0);

  // El seed quedó limpio: sin productos/clientes/pedidos de prueba
  const productos = await api('GET', '/api/productos');
  assert.equal(productos.data.length, 12);
  assert.ok(!productos.data.some((p) => p.sku.startsWith('TST-')));
  assert.equal((await api('GET', '/api/clientes')).data.length, 6);
  assert.equal((await api('GET', '/api/pedidos')).data.length, 6);
  assert.equal((await api('GET', '/api/inventario/movimientos')).data.length, 16);
  const bajos = await api('GET', '/api/productos?bajo_stock=1');
  assert.deepEqual(new Set(bajos.data.map((p) => p.id_producto)), new Set([4, 7, 8]));

  // Stock del seed según la especificación (actual / reservado / disponible)
  const stockEsperado = [
    [38, 0, 38], [57, 0, 57], [25, 2, 23], [3, 1, 2], [29, 0, 29], [78, 0, 78],
    [9, 0, 9], [4, 0, 4], [100, 2, 98], [18, 1, 17], [22, 0, 22], [7, 0, 7],
  ];
  const stockSql = await sql(
    'SELECT id_producto, stock_actual, stock_reservado, (stock_actual - stock_reservado) AS disponible FROM productos ORDER BY id_producto'
  );
  assert.equal(stockSql.length, 12);
  for (let i = 0; i < 12; i += 1) {
    const fila = stockSql[i];
    assert.equal(Number(fila.id_producto), i + 1);
    assert.deepEqual(
      [Number(fila.stock_actual), Number(fila.stock_reservado), Number(fila.disponible)],
      stockEsperado[i],
      `Stock inesperado en producto ${i + 1}`
    );
  }

  // Pagos del seed: 3 APLICADO + 1 REEMBOLSADO; 6 pedidos uno por estado
  const pagosSeed = await sql('SELECT estado, COUNT(*) AS n FROM pagos GROUP BY estado ORDER BY estado');
  const mapaPagos = Object.fromEntries(pagosSeed.map((p) => [p.estado, Number(p.n)]));
  assert.deepEqual(mapaPagos, { APLICADO: 3, REEMBOLSADO: 1 });
  const estadosSeed = await sql('SELECT estado, COUNT(*) AS n FROM pedidos GROUP BY estado');
  assert.equal(estadosSeed.length, 6);
  assert.ok(estadosSeed.every((e) => Number(e.n) === 1));

  // Dashboard tras el reset vuelve a los valores del seed
  const dash = await api('GET', '/api/dashboard');
  assert.equal(dash.status, 200);
  assert.equal(dash.data.resumen.productos_activos, 12);
  assert.equal(dash.data.resumen.productos_bajo_stock, 3);
  assert.equal(dash.data.resumen.pedidos_abiertos, 3);
  assert.equal(dash.data.resumen.pedidos_mes, 5);
  assert.equal(centavos(dash.data.resumen.ventas_totales), centavos(6185.87));
  assert.equal(dash.data.stock_bajo.length, 3);
  assert.equal(dash.data.ultimos_pedidos.length, 6);

  // Invariantes finales sobre el seed recién restablecido
  await verificarInvariantes('seed tras reset');
});
