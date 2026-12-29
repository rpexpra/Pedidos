// Pruebas unitarias sin base de datos: parser SQL/PL/SQL, validadores y configuración.
// Ejecutar con: npm run test:unit   (o: node --test tests/unit.test.mjs)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { splitStatements } from '../src/sqlRunner.js';
import {
  HttpError,
  ESTADOS_PEDIDO,
  METODOS_PAGO,
  requireBody,
  parseInteger,
  requiredInt,
  optionalInt,
  parseId,
  parseNumber,
  requiredNumber,
  optionalNumber,
  requiredString,
  optionalString,
  requiredBoolean,
  requiredEnum,
  optionalEnum,
  optionalQueryString,
  optionalQueryInt,
  parseDateOnly,
  parseFiltroActivo,
} from '../src/validators.js';
import { readConfig, validarConfigServidor, esPasswordPlaceholder, serviceNameFromConnectString } from '../src/config.js';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function esperaHttpError(fn, status, patronMensaje) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof HttpError, `Se esperaba HttpError y llegó: ${err}`);
    assert.equal(err.status, status);
    if (patronMensaje) assert.match(err.message, patronMensaje);
    return true;
  });
}

// ============================ PARSER SQL ============================

test('parser: sentencias SQL de una línea separadas por ;', () => {
  const stmts = splitStatements('SELECT 1 FROM dual;\nSELECT 2 FROM dual;\n');
  assert.deepEqual(stmts, ['SELECT 1 FROM dual', 'SELECT 2 FROM dual']);
});

test('parser: sentencia SQL multilínea se acumula hasta el ; final de línea', () => {
  const sql = `CREATE TABLE ejemplo (
  id NUMBER PRIMARY KEY,
  nombre VARCHAR2(50) NOT NULL
);
INSERT INTO ejemplo (id, nombre)
VALUES (1, 'Uno');`;
  const stmts = splitStatements(sql);
  assert.equal(stmts.length, 2);
  assert.match(stmts[0], /^CREATE TABLE ejemplo \(/);
  assert.match(stmts[0], /nombre VARCHAR2\(50\) NOT NULL\n\)$/);
  assert.equal(stmts[1], "INSERT INTO ejemplo (id, nombre)\nVALUES (1, 'Uno')");
});

test('parser: ignora comentarios, líneas en blanco y delimitadores sueltos fuera de sentencias', () => {
  const sql = `-- comentario inicial
-- otro comentario;

/* bloque de comentario
   que ocupa varias líneas */
SELECT 1 FROM dual;

-- entre sentencias
SELECT 2
  FROM dual;

/`;
  const stmts = splitStatements(sql);
  assert.deepEqual(stmts, ['SELECT 1 FROM dual', 'SELECT 2\n  FROM dual']);
});

test('parser: el ; dentro de literales de cadena no termina la sentencia', () => {
  const sql = `INSERT INTO t (a) VALUES ('hola; mundo');
INSERT INTO t (a) VALUES ('termina con ;');
INSERT INTO t (a) VALUES ('no termina;
');
SELECT 1 FROM dual;`;
  const stmts = splitStatements(sql);
  assert.equal(stmts.length, 4);
  assert.equal(stmts[0], "INSERT INTO t (a) VALUES ('hola; mundo')");
  assert.equal(stmts[1], "INSERT INTO t (a) VALUES ('termina con ;')");
  assert.equal(stmts[2], "INSERT INTO t (a) VALUES ('no termina;\n')");
  assert.equal(stmts[3], 'SELECT 1 FROM dual');
});

test('parser: comillas escapadas (dos comillas simples) dentro de cadenas', () => {
  const sql = `INSERT INTO t (a) VALUES ('it''s; ok');\nSELECT 2 FROM dual;`;
  const stmts = splitStatements(sql);
  assert.deepEqual(stmts, ["INSERT INTO t (a) VALUES ('it''s; ok')", 'SELECT 2 FROM dual']);
});

test('parser: ; dentro de un comentario de línea no termina la sentencia', () => {
  const sql = `SELECT 1 FROM dual; -- fin; comentario
SELECT 2 FROM dual; -- otro;
`;
  const stmts = splitStatements(sql);
  assert.deepEqual(stmts, ['SELECT 1 FROM dual', 'SELECT 2 FROM dual']);
});

test('parser: bloques PL/SQL terminados por / (pantalla, package body, anónimo)', () => {
  const sql = `CREATE OR REPLACE PACKAGE p AS
  PROCEDURE x;
END p;
/
CREATE OR REPLACE PACKAGE BODY p AS
  PROCEDURE x IS
  BEGIN
    INSERT INTO t VALUES ('a;b');
  END x;
END p;
/
DECLARE
  v NUMBER;
BEGIN
  v := 1;
  -- una línea con ; dentro del bloque
  NULL;
END;
/
SELECT 1 FROM dual;
`;
  const stmts = splitStatements(sql);
  assert.equal(stmts.length, 4);
  assert.match(stmts[0], /^CREATE OR REPLACE PACKAGE p AS/);
  assert.match(stmts[0], /END p;$/);
  assert.match(stmts[1], /^CREATE OR REPLACE PACKAGE BODY p AS/);
  assert.match(stmts[1], /END p;$/);
  assert.match(stmts[2], /^DECLARE/);
  assert.match(stmts[2], /END;$/);
  assert.equal(stmts[3], 'SELECT 1 FROM dual');
  for (const s of stmts) {
    assert.notEqual(s.trim(), '/');
    assert.ok(!s.includes('\n/\n'));
  }
});

test('parser: CREATE OR REPLACE VIEW / TABLE / SEQUENCE son SQL normal (no PL/SQL)', () => {
  const sql = `CREATE OR REPLACE VIEW v AS
SELECT 1 AS a FROM dual;
CREATE SEQUENCE s START WITH 1;
CREATE OR REPLACE PROCEDURE pr IS
BEGIN
  NULL;
END;
/
`;
  const stmts = splitStatements(sql);
  assert.equal(stmts.length, 3);
  assert.match(stmts[0], /^CREATE OR REPLACE VIEW v/);
  assert.match(stmts[1], /^CREATE SEQUENCE s/);
  assert.match(stmts[2], /^CREATE OR REPLACE PROCEDURE pr/);
});

test('parser: error claro si un bloque PL/SQL no termina con /', () => {
  const sql = `CREATE OR REPLACE PACKAGE p AS
  PROCEDURE x;
END p;
`;
  assert.throws(() => splitStatements(sql), (err) => {
    assert.match(err.message, /PL\/SQL/);
    assert.match(err.message, /"\/"/);
    return true;
  });
  assert.throws(() => splitStatements('BEGIN\n  NULL;\nEND;\n'), /sin cerrar/);
});

test('parser: error claro si una sentencia SQL no termina con ;', () => {
  assert.throws(() => splitStatements('SELECT 1 FROM dual'), /sin cerrar/);
  assert.throws(() => splitStatements('SELECT 1 FROM dual;\nSELECT 2 FROM dual'), /;/);
});

test('parser: soporta BOM, CRLF y script vacío', () => {
  const stmts = splitStatements('\uFEFFSELECT 1 FROM dual;\r\n\r\n-- comentario\r\nSELECT 2 FROM dual;\r\n');
  assert.deepEqual(stmts, ['SELECT 1 FROM dual', 'SELECT 2 FROM dual']);
  assert.deepEqual(splitStatements('\n\n-- solo comentarios\n'), []);
  assert.deepEqual(splitStatements(''), []);
});

test('parser: rechaza argumentos que no sean cadena', () => {
  assert.throws(() => splitStatements(null), TypeError);
  assert.throws(() => splitStatements(123), TypeError);
});

test('parser: los scripts reales de app/sql se dividen sin errores', (t) => {
  const sqlDir = path.join(appRoot, 'sql');
  if (!fs.existsSync(sqlDir)) {
    t.skip('app/sql aún no existe');
    return;
  }
  const archivos = ['00_reset.sql', '01_esquema.sql', '02_plsql.sql', '03_vistas.sql', '04_datos.sql'];
  const resultados = {};
  for (const archivo of archivos) {
    const ruta = path.join(sqlDir, archivo);
    if (!fs.existsSync(ruta)) {
      t.skip(`falta ${archivo}`);
      return;
    }
    const contenido = fs.readFileSync(ruta, 'utf8');
    const stmts = splitStatements(contenido);
    assert.ok(stmts.length > 0, `${archivo} no produjo sentencias`);
    for (const s of stmts) {
      assert.notEqual(s.trim(), '/', `${archivo} contiene un delimitador / suelto`);
    }
    resultados[archivo] = stmts;
  }
  for (const s of [...resultados['01_esquema.sql'], ...resultados['03_vistas.sql']]) {
    assert.ok(!s.trimEnd().endsWith(';'), 'una sentencia SQL dejó un ; al final');
  }
  assert.equal(resultados['00_reset.sql'].length, 2);
  assert.equal(resultados['00_reset.sql'][0].split('\n')[0], 'DECLARE');
  assert.equal(resultados['00_reset.sql'][1], 'PURGE RECYCLEBIN');

  assert.equal(resultados['02_plsql.sql'].length, 6);
  for (const s of resultados['02_plsql.sql']) assert.match(s, /^CREATE OR REPLACE PACKAGE/i);

  assert.equal(resultados['03_vistas.sql'].length, 6);
  for (const s of resultados['03_vistas.sql']) assert.match(s, /^CREATE OR REPLACE VIEW/i);

  assert.equal(resultados['04_datos.sql'].length, 4);
  for (const s of resultados['04_datos.sql']) assert.match(s, /^DECLARE/);

  assert.ok(resultados['01_esquema.sql'].length >= 27, '01_esquema.sql debería tener al menos 27 sentencias');
  assert.equal(resultados['01_esquema.sql'].filter((s) => /^CREATE TABLE/i.test(s)).length, 8);
  assert.equal(resultados['01_esquema.sql'].filter((s) => /^CREATE INDEX/i.test(s)).length, 11);
  assert.ok(resultados['01_esquema.sql'].some((s) => /^CREATE TABLE productos/i.test(s)));
});

// ============================ VALIDADORES ============================

test('validators: HttpError tiene status, message y es instancia de Error', () => {
  const err = new HttpError(409, 'Conflicto');
  assert.ok(err instanceof Error);
  assert.equal(err.status, 409);
  assert.equal(err.message, 'Conflicto');
  assert.equal(err.name, 'HttpError');
});

test('validators: requireBody acepta objetos y rechaza null, arreglos y primitivos', () => {
  const cuerpo = { a: 1 };
  assert.equal(requireBody(cuerpo), cuerpo);
  assert.deepEqual(requireBody({}), {});
  for (const invalido of [null, undefined, [], 'texto', 5, true]) {
    esperaHttpError(() => requireBody(invalido), 400, /objeto JSON/);
  }
});

test('validators: requiredString recorta, exige texto no vacío y respeta máximo', () => {
  assert.equal(requiredString('  hola  ', 'nombre', { max: 10 }), 'hola');
  esperaHttpError(() => requiredString('', 'nombre'), 400, /nombre.*obligatorio/);
  esperaHttpError(() => requiredString('   ', 'nombre'), 400, /obligatorio/);
  esperaHttpError(() => requiredString(null, 'nombre'), 400, /obligatorio/);
  esperaHttpError(() => requiredString(undefined, 'nombre'), 400, /obligatorio/);
  esperaHttpError(() => requiredString(123, 'nombre'), 400, /obligatorio/);
  esperaHttpError(() => requiredString('12345678901', 'nombre', { max: 10 }), 400, /no puede exceder 10/);
  assert.equal(requiredString('1234567890', 'nombre', { max: 10 }), '1234567890');
  esperaHttpError(() => requiredString('a', 'x', { min: 2 }), 400);
});

test('validators: optionalString convierte vacíos a null y valida tipo/longitud', () => {
  assert.equal(optionalString(undefined, 'x'), null);
  assert.equal(optionalString(null, 'x'), null);
  assert.equal(optionalString('', 'x'), null);
  assert.equal(optionalString('   ', 'x'), null);
  assert.equal(optionalString('  hola  ', 'x', { max: 4 }), 'hola');
  esperaHttpError(() => optionalString('abcde', 'x', { max: 4 }), 400, /no puede exceder 4/);
  esperaHttpError(() => optionalString(123, 'x'), 400, /debe ser texto/);
  esperaHttpError(() => optionalString({}, 'x'), 400);
});

test('validators: parseInteger y requiredInt/optionalInt', () => {
  assert.equal(parseInteger(5, 'n'), 5);
  assert.equal(parseInteger(0, 'n'), 0);
  assert.equal(parseInteger(-3, 'n'), -3);
  assert.equal(parseInteger('12', 'n'), 12);
  assert.equal(parseInteger(' 12 ', 'n'), 12);
  assert.equal(parseInteger(7, 'n', { min: 1, max: 10 }), 7);
  for (const malo of [1.5, '1.5', 'abc', '', '  ', null, undefined, true, NaN, Infinity, {}, []]) {
    esperaHttpError(() => parseInteger(malo, 'n'), 400, /número entero/);
  }
  esperaHttpError(() => parseInteger(0, 'n', { min: 1 }), 400, /mayor o igual a 1/);
  esperaHttpError(() => parseInteger(11, 'n', { max: 10 }), 400, /rango/);

  assert.equal(requiredInt(3, 'cantidad', { min: 1 }), 3);
  assert.equal(requiredInt('3', 'cantidad', { min: 1 }), 3);
  esperaHttpError(() => requiredInt(undefined, 'cantidad'), 400, /obligatorio/);
  esperaHttpError(() => requiredInt('', 'cantidad'), 400, /obligatorio/);
  esperaHttpError(() => requiredInt(null, 'cantidad'), 400, /obligatorio/);
  esperaHttpError(() => requiredInt(0, 'cantidad', { min: 1 }), 400);

  assert.equal(optionalInt(undefined, 'n', { porDefecto: 5 }), 5);
  assert.equal(optionalInt(null, 'n', { porDefecto: 5 }), 5);
  assert.equal(optionalInt('', 'n', { porDefecto: 5 }), 5);
  assert.equal(optionalInt(0, 'n', { porDefecto: 5 }), 0);
  assert.equal(optionalInt(0, 'n', { porDefecto: null, min: 0 }), 0);
  esperaHttpError(() => optionalInt('x', 'n'), 400);
});

test('validators: parseId exige entero positivo', () => {
  assert.equal(parseId('15'), 15);
  assert.equal(parseId(1), 1);
  assert.equal(parseId(' 42 ', 'id_cliente'), 42);
  for (const malo of [0, -1, '0', 1.5, 'abc', '', null, undefined, '1e3']) {
    esperaHttpError(() => parseId(malo), 400);
  }
});

test('validators: parseNumber / requiredNumber / optionalNumber', () => {
  assert.equal(parseNumber(12.5, 'precio'), 12.5);
  assert.equal(parseNumber('12.5', 'precio'), 12.5);
  assert.equal(parseNumber(0, 'precio', { min: 0 }), 0);
  esperaHttpError(() => parseNumber(-1, 'precio', { min: 0 }), 400, /mayor o igual a 0/);
  esperaHttpError(() => parseNumber(101, 'pct', { min: 0, max: 100 }), 400, /excede/);
  for (const malo of [NaN, Infinity, -Infinity, '', '  ', 'abc', null, undefined, true, {}, []]) {
    esperaHttpError(() => parseNumber(malo, 'precio'), 400, /número válido/);
  }
  assert.equal(requiredNumber('99.9', 'precio', { min: 0 }), 99.9);
  esperaHttpError(() => requiredNumber(undefined, 'precio'), 400, /obligatorio/);
  esperaHttpError(() => requiredNumber('', 'precio'), 400, /obligatorio/);
  assert.equal(optionalNumber(undefined, 'costo', { porDefecto: null, min: 0 }), null);
  assert.equal(optionalNumber('', 'costo', { porDefecto: null, min: 0 }), null);
  assert.equal(optionalNumber(0, 'costo', { porDefecto: null, min: 0 }), 0);
  esperaHttpError(() => optionalNumber(-5, 'costo', { min: 0 }), 400);
});

test('validators: requiredBoolean es estricto', () => {
  assert.equal(requiredBoolean(true, 'activo'), true);
  assert.equal(requiredBoolean(false, 'activo'), false);
  for (const malo of ['true', 'false', 1, 0, null, undefined, {}, []]) {
    esperaHttpError(() => requiredBoolean(malo, 'activo'), 400, /verdadero o falso/);
  }
});

test('validators: enums de pedidos y métodos de pago', () => {
  assert.deepEqual(ESTADOS_PEDIDO, ['PENDIENTE', 'CONFIRMADO', 'PAGADO', 'ENVIADO', 'ENTREGADO', 'CANCELADO']);
  assert.deepEqual(METODOS_PAGO, ['EFECTIVO', 'TARJETA', 'TRANSFERENCIA']);
  assert.equal(requiredEnum('tarjeta', 'metodo', METODOS_PAGO), 'TARJETA');
  assert.equal(requiredEnum(' Efectivo ', 'metodo', METODOS_PAGO), 'EFECTIVO');
  esperaHttpError(() => requiredEnum('BITCOIN', 'metodo', METODOS_PAGO), 400, /EFECTIVO, TARJETA, TRANSFERENCIA/);
  esperaHttpError(() => requiredEnum(undefined, 'metodo', METODOS_PAGO), 400, /obligatorio/);
  esperaHttpError(() => requiredEnum('', 'metodo', METODOS_PAGO), 400, /obligatorio/);
  assert.equal(optionalEnum('confirmado', 'estado', ESTADOS_PEDIDO, null), 'CONFIRMADO');
  assert.equal(optionalEnum('', 'estado', ESTADOS_PEDIDO, null), null);
  assert.equal(optionalEnum(undefined, 'estado', ESTADOS_PEDIDO, null), null);
  esperaHttpError(() => optionalEnum('VOLANDO', 'estado', ESTADOS_PEDIDO, null), 400);
});

test('validators: filtros de query y activo', () => {
  assert.equal(optionalQueryString(undefined, 'q'), null);
  assert.equal(optionalQueryString('   ', 'q'), null);
  assert.equal(optionalQueryString('  teclado ', 'q'), 'teclado');
  esperaHttpError(() => optionalQueryString('x'.repeat(101), 'q'), 400, /no puede exceder 100/);

  assert.equal(optionalQueryInt(undefined, 'id'), null);
  assert.equal(optionalQueryInt('', 'id'), null);
  assert.equal(optionalQueryInt('5', 'id', { min: 1 }), 5);
  esperaHttpError(() => optionalQueryInt('x', 'id'), 400);
  esperaHttpError(() => optionalQueryInt('0', 'id', { min: 1 }), 400);
  esperaHttpError(() => optionalQueryInt('1.5', 'id'), 400);

  assert.equal(parseFiltroActivo(undefined), 'S');
  assert.equal(parseFiltroActivo(''), 'S');
  assert.equal(parseFiltroActivo('s'), 'S');
  assert.equal(parseFiltroActivo('N'), 'N');
  assert.equal(parseFiltroActivo('todos'), 'TODOS');
  esperaHttpError(() => parseFiltroActivo('X'), 400, /S, N o TODOS/);
});

test('validators: parseDateOnly YYYY-MM-DD', () => {
  const d = parseDateOnly('2026-12-22', 'desde');
  assert.ok(d instanceof Date);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 11);
  assert.equal(d.getDate(), 22);
  assert.equal(d.getHours(), 0);
  assert.equal(parseDateOnly(undefined, 'desde'), null);
  assert.equal(parseDateOnly('', 'desde'), null);
  assert.equal(parseDateOnly('2024-02-29', 'desde').getDate(), 29);
  esperaHttpError(() => parseDateOnly('desde', 'desde'), 400, /YYYY-MM-DD/);
  for (const malo of ['22-12-2026', '2026/12/22', '2026-1-2', '2026-13-01', '2026-00-10', '2026-12-32', '2025-02-29', '2026-02-30', 20261222, {}]) {
    esperaHttpError(() => parseDateOnly(malo, 'desde'), 400, /fecha|YYYY-MM-DD/);
  }
  esperaHttpError(() => parseDateOnly('', 'desde', { requerido: true }), 400, /obligatorio/);
});

// ============================ CONFIGURACIÓN ============================

test('config: readConfig usa defaults y no truena con entorno vacío', () => {
  const c = readConfig({});
  assert.equal(c.port, 3000);
  assert.equal(c.dbUser, '');
  assert.equal(c.dbPassword, '');
  assert.equal(c.dbConnectString, 'localhost:1521/ORCLPDB1');
  assert.equal(c.allowDbInit, true);

  const c2 = readConfig({
    PORT: '4000',
    DB_USER: ' PRACTICAS_TEST ',
    DB_PASSWORD: 'secreto',
    DB_CONNECT_STRING: 'localhost:1521/ORCLPDB1',
    ALLOW_DB_INIT: 'false',
  });
  assert.deepEqual(c2, {
    port: 4000,
    dbUser: 'PRACTICAS_TEST',
    dbPassword: 'secreto',
    dbConnectString: 'localhost:1521/ORCLPDB1',
    allowDbInit: false,
  });
  assert.equal(readConfig({ PORT: 'abc' }).port, 3000);
  assert.equal(readConfig({ PORT: '70000' }).port, 3000);
  assert.equal(readConfig({ ALLOW_DB_INIT: '0' }).allowDbInit, false);
  assert.equal(readConfig({ ALLOW_DB_INIT: 'true' }).allowDbInit, true);
});

test('config: validarConfigServidor detecta faltantes y placeholder de contraseña', () => {
  assert.equal(esPasswordPlaceholder(''), true);
  assert.equal(esPasswordPlaceholder('CAMBIAR_POR_TU_PASSWORD_DE_PRACTICAS'), true);
  assert.equal(esPasswordPlaceholder('otraCAMBIARcosa'), true);
  assert.equal(esPasswordPlaceholder('ClaveReal123'), false);

  const bien = { dbUser: 'PRACTICAS', dbPassword: 'ClaveReal', dbConnectString: 'localhost:1521/ORCLPDB1' };
  assert.deepEqual(validarConfigServidor(bien), []);

  const problemas = validarConfigServidor({ dbUser: '', dbPassword: 'CAMBIAR_POR_TU_PASSWORD_DE_PRACTICAS', dbConnectString: '' });
  assert.equal(problemas.length, 3);
  assert.ok(problemas.some((p) => /DB_USER/.test(p)));
  assert.ok(problemas.some((p) => /DB_PASSWORD/.test(p)));
  assert.ok(problemas.some((p) => /DB_CONNECT_STRING/.test(p)));
  assert.ok(problemas.some((p) => /app\/\.env/.test(p)));

  const sinPassword = validarConfigServidor({ dbUser: 'PRACTICAS', dbPassword: '', dbConnectString: 'x' });
  assert.equal(sinPassword.length, 1);
  assert.match(sinPassword[0], /DB_PASSWORD/);
});

test('config: serviceNameFromConnectString extrae el servicio', () => {
  assert.equal(serviceNameFromConnectString('localhost:1521/ORCLPDB1'), 'ORCLPDB1');
  assert.equal(serviceNameFromConnectString('//localhost:1521/ORCLPDB1'), 'ORCLPDB1');
  assert.equal(serviceNameFromConnectString('localhost/ORCLPDB1'), 'ORCLPDB1');
  assert.equal(
    serviceNameFromConnectString('(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=localhost)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=ORCLPDB1)))'),
    'ORCLPDB1'
  );
  assert.equal(serviceNameFromConnectString(''), '');
  assert.equal(serviceNameFromConnectString(null), '');
});
