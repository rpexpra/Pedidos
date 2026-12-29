// Arranque del servidor HTTP "Inventario & Ventas".
// Carga app/.env con ruta absoluta, valida configuración, crea el pool (poolMin 0)
// y escucha en PORT. Cierre ordenado con SIGINT/SIGTERM.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const rutaEnv = path.join(appRoot, '.env');
const resultadoDotenv = dotenv.config({ path: rutaEnv, quiet: true });

function salirConError(titulo, lineas) {
  console.error(`\n[ERROR] ${titulo}`);
  for (const linea of lineas) console.error(`  - ${linea}`);
  console.error('');
  process.exit(1);
}

if (resultadoDotenv.error && resultadoDotenv.error.code !== 'ENOENT') {
  console.warn(`[aviso] No se pudo leer ${rutaEnv}: ${resultadoDotenv.error.message}`);
}
if (resultadoDotenv.error && resultadoDotenv.error.code === 'ENOENT') {
  console.warn(`[aviso] No existe ${rutaEnv}; se usarán solo las variables de entorno del sistema.`);
}

const { readConfig, validarConfigServidor } = await import('./src/config.js');
const { initPool, closePool } = await import('./src/db.js');
const { createApp } = await import('./src/app.js');

const config = readConfig(process.env);
const problemas = validarConfigServidor(config);
if (problemas.length > 0) {
  salirConError('No se puede iniciar el servidor: configuración incompleta en app/.env', [
    ...problemas,
    'Copia app/.env.example a app/.env y completa los valores reales.',
  ]);
}

try {
  await initPool(config);
} catch (err) {
  salirConError('No se pudo crear el pool de conexiones a Oracle', [
    String(err?.message || err),
    'Revisa DB_USER, DB_PASSWORD y DB_CONNECT_STRING en app/.env.',
  ]);
}

const app = createApp({ allowDbInit: config.allowDbInit, config });
const servidor = app.listen(config.port, () => {
  const url = `http://localhost:${config.port}`;
  console.log('Inventario & Ventas · API lista');
  console.log(`  URL:      ${url}`);
  console.log(`  Usuario:  ${config.dbUser}`);
  console.log(`  Conexión: ${config.dbConnectString}`);
  console.log(`  Inicialización web (ALLOW_DB_INIT): ${config.allowDbInit ? 'habilitada' : 'deshabilitada'}`);
  console.log('  (El pool se crea con poolMin 0: si Oracle está apagado, /api/health responderá 503.)');
});

servidor.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`\n[ERROR] El puerto ${config.port} ya está en uso. Cambia PORT en app/.env o detén el otro proceso.\n`);
  } else {
    console.error('\n[ERROR] El servidor HTTP no pudo arrancar:', err?.message || err, '\n');
  }
  process.exit(1);
});

let cerrando = false;
async function cierreOrdenado(senal) {
  if (cerrando) return;
  cerrando = true;
  console.log(`\n[${senal}] Cerrando servidor...`);
  const forzar = setTimeout(() => {
    console.error('[aviso] El cierre tardó demasiado; se fuerza la salida.');
    process.exit(1);
  }, 10000);
  forzar.unref();

  servidor.close(async () => {
    await closePool();
    console.log('Servidor y pool cerrados correctamente.');
    process.exit(0);
  });
  if (typeof servidor.closeIdleConnections === 'function') servidor.closeIdleConnections();
}

process.on('SIGINT', () => {
  cierreOrdenado('SIGINT');
});
process.on('SIGTERM', () => {
  cierreOrdenado('SIGTERM');
});
