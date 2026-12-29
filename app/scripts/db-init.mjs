#!/usr/bin/env node
// CLI de base de datos:
//   npm run db:init   -> despliega 01..04 solo si el esquema NO está listo
//   npm run db:reset  -> ejecuta 00_reset + 01..04 (borra y recrea; pierde datos)
// Uso: node scripts/db-init.mjs [--reset] [--help]
// Carga app/.env (ruta absoluta); las variables de entorno del sistema tienen prioridad.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rutaEnv = path.join(appRoot, '.env');

dotenv.config({ path: rutaEnv, quiet: true });

const { readConfig, validarConfigServidor } = await import('../src/config.js');
const { initPool, closePool } = await import('../src/db.js');
const { deploySchema, getAdminStatus } = await import('../src/deploy.js');

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(`Uso: node scripts/db-init.mjs [--reset]

  (sin opciones)  Inicializa la base de datos solo si el esquema no está listo.
  --reset         Borra todos los objetos de la aplicación y los vuelve a crear con los datos de ejemplo.
                  ¡ADVERTENCIA! Se pierden todos los datos del esquema configurado en DB_USER.

Lee la configuración de ${rutaEnv} (o de las variables de entorno del sistema).`);
  process.exit(0);
}
const desconocidos = args.filter((a) => a !== '--reset');
if (desconocidos.length > 0) {
  console.error(`[ERROR] Opción no reconocida: ${desconocidos.join(' ')}`);
  console.error('Usa --reset para restablecer o --help para ver la ayuda.');
  process.exit(1);
}
const modoReset = args.includes('--reset');

function mensajeAmigable(err) {
  const codigo = Number.isInteger(err?.errorNum) ? err.errorNum : null;
  const texto = String(err?.message || err || '');
  if (codigo === 1017 || /ORA-01017/.test(texto)) {
    return 'Credenciales inválidas: revisa DB_USER y DB_PASSWORD en app/.env.';
  }
  if (
    [12541, 12514, 12505, 12545, 12560, 12170].includes(codigo) ||
    /ORA-(12541|12514|12505|12545|12560|12170)|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|DPI-1047/.test(texto)
  ) {
    return `No se pudo conectar a Oracle. ¿Está iniciado el contenedor oracle19c y es correcta DB_CONNECT_STRING? (${texto.split('\n')[0]})`;
  }
  if (codigo === 1031 || /ORA-01031/.test(texto)) {
    return `El usuario no tiene privilegios suficientes para completar el despliegue. (${texto.split('\n')[0]})`;
  }
  if (codigo === 955 || /ORA-00955/.test(texto)) {
    return 'Ya existen objetos con el mismo nombre en el esquema. Si quieres borrarlos y recrearlos usa: npm run db:reset';
  }
  return texto;
}

function imprimirEstado(estado) {
  const o = estado.objetos;
  console.log('  Estado del esquema:');
  console.log(`    Esquema listo: ${estado.esquema_listo ? 'SÍ' : 'NO'}`);
  console.log(
    `    Objetos encontrados: ${o.tablas}/8 tablas, ${o.vistas}/6 vistas, ${o.packages}/3 packages, ` +
      `${o.package_bodies}/3 package bodies, ${o.secuencias}/8 secuencias, ${o.indices} índices`
  );
  console.log(`    Objetos válidos requeridos: ${estado.total_validos}/28 · inválidos: ${estado.invalidos}`);
  if (estado.faltantes.length > 0) {
    console.log(`    Faltantes: ${estado.faltantes.join(', ')}`);
  }
  if (estado.filas && Object.keys(estado.filas).length > 0) {
    const f = estado.filas;
    console.log('  Filas:');
    console.log(
      `    productos: ${f.productos} · clientes: ${f.clientes} · pedidos: ${f.pedidos} · ` +
        `detalle_pedido: ${f.detalle_pedido} · pagos: ${f.pagos} · inventario_movimientos: ${f.inventario_movimientos}`
    );
  }
}

async function principal() {
  const config = readConfig(process.env);
  const problemas = validarConfigServidor(config);
  if (problemas.length > 0) {
    console.error('\n[ERROR] Configuración incompleta en app/.env:');
    for (const p of problemas) console.error(`  - ${p}`);
    console.error('Copia app/.env.example a app/.env y completa los valores reales.\n');
    process.exitCode = 1;
    return;
  }

  console.log(`Conectando a Oracle como ${config.dbUser} en ${config.dbConnectString}...`);
  const pool = await initPool(config);
  const conn = await pool.getConnection();
  try {
    if (!modoReset) {
      const actual = await getAdminStatus(conn, { allowDbInit: true });
      if (actual.esquema_listo) {
        console.log('\nLa base de datos ya está inicializada y lista; no se hizo ningún cambio.');
        imprimirEstado(actual);
        console.log('\nSi quieres borrarla y recrearla con los datos de ejemplo, ejecuta: npm run db:reset\n');
        process.exitCode = 1;
        return;
      }
      console.log('\nEl esquema no está listo; ejecutando despliegue (01_esquema → 04_datos) sin borrar nada...');
    } else {
      console.log('\nModo --reset: se eliminarán TODOS los objetos de la aplicación y se recrearán (00_reset → 04_datos)...');
    }

    const estado = await deploySchema(conn, {
      reset: modoReset,
      allowDbInit: true,
      onPaso: (paso) => console.log(`  ✓ ${paso.archivo} (${paso.sentencias} sentencias)`),
    });

    console.log(`\n${modoReset ? 'Base de datos restablecida' : 'Base de datos inicializada'}.`);
    imprimirEstado(estado);
    if (!estado.esquema_listo) {
      console.error('\n[ERROR] El esquema no quedó listo después del despliegue. Revisa los objetos faltantes o inválidos.');
      process.exitCode = 1;
      return;
    }
    console.log('\nListo. Ya puedes iniciar el servidor con: npm start\n');
  } finally {
    try {
      await conn.close();
    } catch {
      /* conexión ya cerrada */
    }
    await closePool();
  }
}

try {
  await principal();
} catch (err) {
  console.error(`\n[ERROR] ${mensajeAmigable(err)}\n`);
  if (process.env.DEBUG) console.error(err);
  process.exitCode = 1;
  await closePool();
}
