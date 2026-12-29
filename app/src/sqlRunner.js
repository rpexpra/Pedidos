// Parser y ejecutor de scripts .sql / PL/SQL.
//
// Reglas (sección 2 de la especificación):
//  - Sentencias SQL normales terminadas en ";" (el ";" final al final de la línea).
//  - Bloques PL/SQL (CREATE [OR REPLACE] PACKAGE|PACKAGE BODY|PROCEDURE|FUNCTION|
//    TRIGGER|TYPE, o bloques anónimos DECLARE / BEGIN) terminados por una línea
//    que contiene solo "/".
//  - Se ignoran líneas vacías y comentarios (-- y /* ... */) fuera de una sentencia.
//  - Los ";" dentro de literales de cadena o comentarios no terminan una sentencia.

import { readFile } from 'node:fs/promises';

const RE_INICIO_PLSQL =
  /^(?:CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:EDITIONABLE|NONEDITIONABLE)\s+)?(?:PACKAGE(?:\s+BODY)?|PROCEDURE|FUNCTION|TRIGGER|TYPE(?:\s+BODY)?)\b|DECLARE\b|BEGIN\b)/i;

/**
 * Recorre una línea de SQL y calcula si termina una sentencia.
 * @param {string} linea
 * @param {boolean} enCadena estado de comilla simple abierta de líneas anteriores
 * @returns {{ enCadena: boolean, termina: boolean }}
 */
function analizarLineaSQL(linea, enCadena) {
  let enComilla = enCadena;
  let codigo = '';
  let indiceUltimoNoEspacio = -1;
  for (let i = 0; i < linea.length; i += 1) {
    const c = linea[i];
    if (enComilla) {
      codigo += c;
      if (!/\s/.test(c)) indiceUltimoNoEspacio = i;
      if (c === "'") {
        if (linea[i + 1] === "'") {
          // Comilla escapada dentro del literal
          codigo += "'";
          i += 1;
          indiceUltimoNoEspacio = i;
        } else {
          enComilla = false;
        }
      }
      continue;
    }
    if (c === "'") {
      enComilla = true;
      codigo += c;
      indiceUltimoNoEspacio = i;
      continue;
    }
    if (c === '-' && linea[i + 1] === '-') {
      // Comentario de línea: el resto no es código
      break;
    }
    if (c === '/' && linea[i + 1] === '*') {
      // Comentario de bloque dentro de una línea: se ignora hasta */
      const fin = linea.indexOf('*/', i + 2);
      if (fin === -1) {
        // Comentario de bloque que continúa en la siguiente línea: se corta aquí
        break;
      }
      i = fin + 1;
      continue;
    }
    codigo += c;
    if (!/\s/.test(c)) indiceUltimoNoEspacio = i;
  }
  const recortado = codigo.replace(/\s+$/, '');
  const termina = !enComilla && recortado.endsWith(';');
  return {
    enCadena: enComilla,
    termina,
    indiceSemicolon: termina ? indiceUltimoNoEspacio : -1,
  };
}

/**
 * Divide un script SQL/PL/SQL en sentencias ejecutables.
 * Lanza Error con mensaje en español si un bloque o sentencia no está cerrado.
 * @param {string} sql
 * @returns {string[]}
 */
export function splitStatements(sql) {
  if (typeof sql !== 'string') {
    throw new TypeError('El script SQL debe ser una cadena de texto');
  }
  const texto = sql.replace(/^\uFEFF/, '');
  const lineas = texto.split(/\r\n|\n|\r/);

  const sentencias = [];
  let modo = 'inactivo'; // 'inactivo' | 'sql' | 'plsql'
  let buffer = [];
  let enCadena = false;
  let enBloqueComentario = false;
  let lineaInicio = 0;

  const cerrarSQL = () => {
    const stmt = buffer.join('\n').trim();
    if (stmt) sentencias.push(stmt);
    buffer = [];
    modo = 'inactivo';
    enCadena = false;
  };

  /** Devuelve solo el código anterior al ";" que termina la sentencia (descarta el comentario posterior). */
  const quitarTerminador = (linea, indice) => linea.slice(0, indice);

  const cerrarPlsql = () => {
    const stmt = buffer.join('\n').trim();
    if (stmt) sentencias.push(stmt);
    buffer = [];
    modo = 'inactivo';
  };

  for (let i = 0; i < lineas.length; i += 1) {
    const linea = lineas[i];
    const recortada = linea.trim();

    if (modo === 'plsql') {
      if (recortada === '/') {
        cerrarPlsql();
      } else {
        buffer.push(linea);
      }
      continue;
    }

    if (modo === 'sql') {
      const r = analizarLineaSQL(linea, enCadena);
      enCadena = r.enCadena;
      if (r.termina) {
        buffer.push(quitarTerminador(linea, r.indiceSemicolon));
        cerrarSQL();
      } else {
        buffer.push(linea);
      }
      continue;
    }

    // modo === 'inactivo'
    if (enBloqueComentario) {
      const fin = linea.indexOf('*/');
      if (fin !== -1) enBloqueComentario = false;
      continue;
    }
    if (recortada === '') continue;
    if (recortada.startsWith('--')) continue;
    if (recortada.startsWith('/*')) {
      if (!recortada.includes('*/', 2)) enBloqueComentario = true;
      continue;
    }
    if (recortada === '/') continue; // delimitador suelto sin bloque: se ignora

    lineaInicio = i + 1;
    if (RE_INICIO_PLSQL.test(recortada)) {
      modo = 'plsql';
      buffer = [linea];
      continue;
    }

    // Sentencia SQL normal
    modo = 'sql';
    buffer = [];
    const r = analizarLineaSQL(linea, false);
    enCadena = r.enCadena;
    if (r.termina) {
      buffer.push(quitarTerminador(linea, r.indiceSemicolon));
      cerrarSQL();
    } else {
      buffer.push(linea);
    }
  }

  if (modo === 'plsql') {
    const primera = (buffer.find((l) => l.trim() && !l.trim().startsWith('--')) || '').trim().slice(0, 80);
    throw new Error(
      `Bloque PL/SQL sin cerrar (iniciado en la línea ${lineaInicio}: "${primera}"). ` +
        'Debe terminar con una línea que contenga solo "/".'
    );
  }
  if (modo === 'sql') {
    const primera = (buffer.find((l) => l.trim() && !l.trim().startsWith('--')) || '').trim().slice(0, 80);
    throw new Error(
      `Sentencia SQL sin cerrar (iniciada en la línea ${lineaInicio}: "${primera}"). ` +
        'Debe terminar con ";" al final de una línea.'
    );
  }

  return sentencias;
}

/**
 * Ejecuta un script completo sobre una conexión de node-oracledb.
 * No hace COMMIT propio: los scripts de datos lo incluyen y el llamador decide.
 * @returns {Promise<{ sentencias: number }>}
 */
export async function runScript(conn, sql, { archivo = null } = {}) {
  let sentencias;
  try {
    sentencias = splitStatements(sql);
  } catch (err) {
    const prefijo = archivo ? `Error de sintaxis en ${archivo}: ` : 'Error de sintaxis SQL: ';
    const e = new Error(prefijo + err.message);
    e.cause = err;
    throw e;
  }
  let ejecutadas = 0;
  for (const sentencia of sentencias) {
    ejecutadas += 1;
    try {
      await conn.execute(sentencia);
    } catch (err) {
      const nombre = archivo || 'script SQL';
      const e = new Error(
        `Error al ejecutar la sentencia ${ejecutadas}/${sentencias.length} de ${nombre}: ${err.message}`
      );
      e.cause = err;
      e.errorNum = err.errorNum;
      throw e;
    }
  }
  return { sentencias: ejecutadas };
}

/**
 * Lee y ejecuta un archivo .sql.
 * @returns {Promise<{ archivo: string, sentencias: number }>}
 */
export async function runFile(conn, rutaArchivo) {
  const contenido = await readFile(rutaArchivo, 'utf8');
  const { sentencias } = await runScript(conn, contenido, { archivo: rutaArchivo });
  return { archivo: rutaArchivo, sentencias };
}

export default { splitStatements, runScript, runFile };
