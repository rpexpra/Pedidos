// Estado del esquema y despliegue de scripts SQL en orden (00..04).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { oracledb, lowerRows } from './db.js';
import { runFile } from './sqlRunner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(__dirname, '..');
export const SQL_DIR = path.resolve(APP_ROOT, 'sql');

export const ARCHIVOS_DESPLIEGUE = [
  '01_esquema.sql',
  '02_plsql.sql',
  '03_vistas.sql',
  '04_datos.sql',
];
export const ARCHIVO_RESET = '00_reset.sql';

/** Objetos requeridos (28) agrupados por tipo. */
export const OBJETOS_REQUERIDOS = {
  tablas: [
    'CATEGORIAS',
    'PROVEEDORES',
    'PRODUCTOS',
    'CLIENTES',
    'PEDIDOS',
    'DETALLE_PEDIDO',
    'PAGOS',
    'INVENTARIO_MOVIMIENTOS',
  ],
  vistas: [
    'V_PRODUCTOS',
    'V_KARDEX',
    'V_PEDIDOS_RESUMEN',
    'V_VENTAS_POR_PRODUCTO',
    'V_INVENTARIO_POR_CATEGORIA',
    'V_PEDIDOS_POR_ESTADO',
  ],
  packages: ['PKG_INVENTARIO', 'PKG_PEDIDOS', 'PKG_REPORTES'],
  package_bodies: ['PKG_INVENTARIO', 'PKG_PEDIDOS', 'PKG_REPORTES'],
  secuencias: [
    'SEQ_CATEGORIAS',
    'SEQ_PROVEEDORES',
    'SEQ_PRODUCTOS',
    'SEQ_CLIENTES',
    'SEQ_PEDIDOS',
    'SEQ_DETALLE_PEDIDO',
    'SEQ_PAGOS',
    'SEQ_MOVIMIENTOS',
  ],
};

export const TABLAS_CONTEO = [
  'productos',
  'clientes',
  'pedidos',
  'detalle_pedido',
  'pagos',
  'inventario_movimientos',
];

const ETIQUETAS = {
  tablas: ['TABLE', 'TABLA'],
  vistas: ['VIEW', 'VISTA'],
  packages: ['PACKAGE', 'PACKAGE'],
  package_bodies: ['PACKAGE BODY', 'PACKAGE BODY'],
  secuencias: ['SEQUENCE', 'SECUENCIA'],
};

/**
 * Calcula el estado del esquema en la conexión dada (usuario actual).
 * @param {import('oracledb').Connection} conn
 * @param {{allowDbInit?: boolean}} [opciones]
 */
export async function getAdminStatus(conn, { allowDbInit = false } = {}) {
  const req = await conn.execute(
    `SELECT object_name, object_type, status
       FROM user_objects
      WHERE object_type IN ('TABLE', 'VIEW', 'PACKAGE', 'PACKAGE BODY', 'SEQUENCE')`,
    {},
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const objetosUsuario = lowerRows(req.rows || []);

  // Mapa tipo|nombre -> status
  const presentes = new Map();
  for (const o of objetosUsuario) {
    presentes.set(`${String(o.object_type).toUpperCase()}|${String(o.object_name).toUpperCase()}`, o.status);
  }

  const objetos = {
    tablas: 0,
    vistas: 0,
    packages: 0,
    package_bodies: 0,
    secuencias: 0,
    indices: 0,
  };
  const faltantes = [];
  let totalValidos = 0;

  for (const [grupo, nombres] of Object.entries(OBJETOS_REQUERIDOS)) {
    const [tipoOracle, etiqueta] = ETIQUETAS[grupo];
    for (const nombre of nombres) {
      const clave = `${tipoOracle}|${nombre.toUpperCase()}`;
      if (presentes.has(clave)) {
        objetos[grupo] += 1;
        if (String(presentes.get(clave)).toUpperCase() === 'VALID') {
          totalValidos += 1;
        }
      } else {
        faltantes.push(`${etiqueta} ${nombre}`);
      }
    }
  }

  const idx = await conn.execute(
    `SELECT COUNT(*) AS n FROM user_indexes WHERE index_name LIKE 'IDX%'`,
    {},
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  objetos.indices = Number(idx.rows?.[0]?.N ?? 0);

  const inv = await conn.execute(
    `SELECT COUNT(*) AS n FROM user_objects WHERE status <> 'VALID'`,
    {},
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const invalidos = Number(inv.rows?.[0]?.N ?? 0);

  const esquemaListo = faltantes.length === 0 && invalidos === 0;

  let filas = {};
  if (esquemaListo) {
    const partes = TABLAS_CONTEO.map(
      (tabla) => `(SELECT COUNT(*) FROM ${tabla}) AS ${tabla}`
    );
    const res = await conn.execute(
      `SELECT ${partes.join(', ')} FROM dual`,
      {},
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const fila = lowerRows(res.rows || [])[0] || {};
    filas = {};
    for (const tabla of TABLAS_CONTEO) {
      filas[tabla] = Number(fila[tabla] ?? 0);
    }
  }

  return {
    esquema_listo: esquemaListo,
    objetos,
    invalidos,
    faltantes,
    total_validos: totalValidos,
    filas,
    permitir_inicializacion: Boolean(allowDbInit),
  };
}

/**
 * Ejecuta los scripts de despliegue en orden. Con reset=true ejecuta primero 00_reset.sql.
 * No hace COMMIT explícito: el DDL confirma solo y 04_datos.sql incluye su COMMIT;
 * el llamador puede hacer commit adicional al terminar.
 * @param {import('oracledb').Connection} conn
 * @param {{reset?: boolean, allowDbInit?: boolean, sqlDir?: string, onPaso?: (paso: {archivo: string, sentencias: number}) => void}} [opciones]
 * @returns {Promise<object>} estado final (mismo shape que getAdminStatus)
 */
export async function deploySchema(conn, { reset = false, allowDbInit = false, sqlDir = SQL_DIR, onPaso } = {}) {
  const archivos = reset ? [ARCHIVO_RESET, ...ARCHIVOS_DESPLIEGUE] : [...ARCHIVOS_DESPLIEGUE];
  const pasos = [];
  for (const archivo of archivos) {
    const ruta = path.resolve(sqlDir, archivo);
    const resultado = await runFile(conn, ruta);
    const paso = { archivo, sentencias: resultado.sentencias };
    pasos.push(paso);
    if (typeof onPaso === 'function') onPaso(paso);
  }
  try {
    await conn.commit();
  } catch (err) {
    // Si la conexión ya hizo commit por DDL, no debe impedir el resultado.
    console.error('[deploy] Aviso al confirmar transacción final:', err.message);
  }
  const estado = await getAdminStatus(conn, { allowDbInit });
  estado.pasos = pasos;
  return estado;
}

export default { getAdminStatus, deploySchema, OBJETOS_REQUERIDOS, APP_ROOT, SQL_DIR };
