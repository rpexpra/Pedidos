// Acceso a Oracle 19c con node-oracledb en modo thin (sin Instant Client).
// Pool singleton + helpers de transacción, normalización de filas y ref cursors.

import oracledb from 'oracledb';

// Formato de salida por defecto: objetos con nombres de columna en MAYÚSCULAS
// (se normalizan a minúsculas con lowerRow/lowerRows antes de responder).
oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
oracledb.autoCommit = false;

let pool = null;
let configPool = null;

/**
 * Crea el pool singleton si no existe. Con poolMin 0 no se conecta en el acto,
 * por lo que el servidor arranca aunque Oracle esté caído.
 * @param {{dbUser:string, dbPassword:string, dbConnectString:string}} config
 */
export async function initPool(config) {
  if (pool) return pool;
  if (!config || !config.dbUser) throw new Error('initPool requiere configuración con dbUser');
  pool = await oracledb.createPool({
    user: config.dbUser,
    password: config.dbPassword,
    connectString: config.dbConnectString,
    poolMin: 0,
    poolMax: 10,
    poolIncrement: 1,
    poolTimeout: 60,
    queueTimeout: 30000,
    connectTimeout: 15,
    stmtCacheSize: 40,
  });
  configPool = { ...config };
  return pool;
}

/** Devuelve el pool activo o lanza un error claro si no se inicializó. */
export function getPool() {
  if (!pool) throw new Error('El pool de conexiones a Oracle no está inicializado');
  return pool;
}

/** Configuración usada al crear el pool (copia). */
export function getPoolConfig() {
  return configPool ? { ...configPool } : null;
}

/** Cierra el pool singleton (cierre ordenado / pruebas). */
export async function closePool() {
  const actual = pool;
  pool = null;
  configPool = null;
  if (actual) {
    try {
      await actual.close(10);
    } catch (err) {
      console.error('[db] Error al cerrar el pool:', err.message);
    }
  }
}

/**
 * Ejecuta fn(conn) con una conexión del pool: COMMIT si termina bien,
 * ROLLBACK si lanza error y siempre libera la conexión.
 * @template T
 * @param {(conn: import('oracledb').Connection) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withConnection(fn) {
  const conn = await getPool().getConnection();
  try {
    const resultado = await fn(conn);
    await conn.commit();
    return resultado;
  } catch (err) {
    try {
      await conn.rollback();
    } catch (errRollback) {
      // Si la conexión ya no sirve, el error original es el relevante.
      console.error('[db] Rollback falló:', errRollback.message);
    }
    throw err;
  } finally {
    try {
      await conn.close();
    } catch (errClose) {
      console.error('[db] Error al liberar conexión:', errClose.message);
    }
  }
}

/** Alias explícito de withConnection (nombre de dominio). */
export const withTransaction = withConnection;

// --------------------------- Normalización ---------------------------

/** Pasa las claves de un objeto de fila a minúsculas. */
export function lowerRow(row) {
  if (row === null || row === undefined) return row;
  const salida = {};
  for (const [clave, valor] of Object.entries(row)) {
    salida[clave.toLowerCase()] = valor;
  }
  return salida;
}

/** Normaliza un arreglo de filas (claves en minúsculas). */
export function lowerRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map(lowerRow);
}

// --------------------------- Binds tipados ---------------------------

export function bindNum(valor) {
  return { dir: oracledb.BIND_IN, type: oracledb.NUMBER, val: valor === undefined ? null : valor };
}

export function bindStr(valor) {
  return { dir: oracledb.BIND_IN, type: oracledb.STRING, val: valor === undefined ? null : valor };
}

export function bindDate(valor) {
  return { dir: oracledb.BIND_IN, type: oracledb.DATE, val: valor === undefined ? null : valor };
}

export function bindOutNum() {
  return { dir: oracledb.BIND_OUT, type: oracledb.NUMBER };
}

export function bindInOutNum(valor) {
  return { dir: oracledb.BIND_INOUT, type: oracledb.NUMBER, val: valor === undefined ? null : valor };
}

// --------------------------- Ejecución ---------------------------

/**
 * Ejecuta una llamada PL/SQL que abre un SYS_REFCURSOR en :cursor.
 * El bind de salida se agrega automáticamente. Devuelve filas con claves en minúsculas.
 * @param {import('oracledb').Connection} conn
 * @param {string} plsql p. ej. "BEGIN pkg_reportes.sp_pedidos_por_estado(:cursor); END;"
 * @param {Record<string, any>} [binds]
 * @returns {Promise<Record<string, any>[]>}
 */
export async function execCursor(conn, plsql, binds = {}) {
  const resultado = await conn.execute(
    plsql,
    { ...binds, cursor: { dir: oracledb.BIND_OUT, type: oracledb.CURSOR } },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const cursor = resultado.outBinds?.cursor;
  if (!cursor) return [];
  try {
    // node-oracledb 26: ResultSet expone getRows() (getObjects() ya no existe).
    // El formato de salida global es OUT_FORMAT_OBJECT, así que devuelve objetos.
    const filas = await cursor.getRows();
    return lowerRows(filas);
  } finally {
    try {
      await cursor.close();
    } catch (err) {
      console.error('[db] Error al cerrar cursor:', err.message);
    }
  }
}

/** Ejecuta una consulta y devuelve filas normalizadas a minúsculas. */
export async function queryRows(conn, sql, binds = {}) {
  const resultado = await conn.execute(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return lowerRows(resultado.rows || []);
}

/** Ejecuta una consulta y devuelve la primera fila normalizada o null. */
export async function queryOne(conn, sql, binds = {}) {
  const filas = await queryRows(conn, sql, binds);
  return filas.length ? filas[0] : null;
}

export { oracledb };
export default {
  initPool,
  getPool,
  closePool,
  withConnection,
  withTransaction,
  lowerRow,
  lowerRows,
  execCursor,
  queryRows,
  queryOne,
  oracledb,
};
