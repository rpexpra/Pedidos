// Configuración de la aplicación a partir de variables de entorno.
// No lee ni valida nada al importar el módulo: todo se hace explícitamente.

const CONNECT_STRING_POR_DEFECTO = 'localhost:1521/ORCLPDB1';
const PORT_POR_DEFECTO = 3000;

/**
 * Convierte un valor de entorno a booleano.
 * Ausente o vacío => valor por defecto; 'false', '0', 'no' => false; resto => true.
 */
function aBooleano(valor, porDefecto = false) {
  if (valor === undefined || valor === null || String(valor).trim() === '') return porDefecto;
  const texto = String(valor).trim().toLowerCase();
  if (['false', '0', 'no', 'off'].includes(texto)) return false;
  if (['true', '1', 'si', 'sí', 'on'].includes(texto)) return true;
  return porDefecto;
}

/**
 * Devuelve { port, dbUser, dbPassword, dbConnectString, allowDbInit }.
 * No lanza errores: la validación se hace con validarConfigServidor().
 */
export function readConfig(env = process.env) {
  const fuente = env || {};
  const portNum = Number.parseInt(String(fuente.PORT ?? '').trim(), 10);
  const port = Number.isInteger(portNum) && portNum > 0 && portNum < 65536 ? portNum : PORT_POR_DEFECTO;

  return {
    port,
    dbUser: String(fuente.DB_USER ?? '').trim(),
    dbPassword: String(fuente.DB_PASSWORD ?? ''),
    dbConnectString: String(fuente.DB_CONNECT_STRING ?? '').trim() || CONNECT_STRING_POR_DEFECTO,
    allowDbInit: aBooleano(fuente.ALLOW_DB_INIT, true),
  };
}

/** true si la contraseña está vacía o sigue siendo el placeholder de ejemplo. */
export function esPasswordPlaceholder(password) {
  const texto = String(password ?? '');
  return texto.trim() === '' || /CAMBIAR/i.test(texto);
}

/**
 * Valida la configuración necesaria para arrancar el servidor o desplegar.
 * Devuelve un arreglo de problemas legibles (vacío si todo está bien).
 */
export function validarConfigServidor(config, { exigirPassword = true } = {}) {
  const problemas = [];
  if (!config || !config.dbUser) {
    problemas.push('Falta DB_USER en app/.env (por ejemplo: DB_USER=PRACTICAS).');
  }
  if (exigirPassword && esPasswordPlaceholder(config?.dbPassword)) {
    problemas.push(
      'Falta DB_PASSWORD en app/.env o todavía tiene el valor de ejemplo "CAMBIAR_POR_TU_PASSWORD_DE_PRACTICAS". ' +
        'Edita app/.env y escribe la contraseña real del usuario de Oracle.'
    );
  }
  if (!config?.dbConnectString) {
    problemas.push('Falta DB_CONNECT_STRING en app/.env (por ejemplo: DB_CONNECT_STRING=localhost:1521/ORCLPDB1).');
  }
  return problemas;
}

/** Extrae el nombre del servicio de un cadena EZConnect u otro formato de conexión. */
export function serviceNameFromConnectString(connectString) {
  const texto = String(connectString ?? '').trim();
  if (!texto) return '';
  // Formato descriptor: (DESCRIPTION=... (SERVICE_NAME=ORCLPDB1) ...)
  const desc = texto.match(/\(\s*SERVICE_NAME\s*=\s*([^)\s]+)\s*\)/i);
  if (desc) return desc[1];
  // Formatos: host:puerto/servicio, //host:puerto/servicio, host/servicio
  const barra = texto.match(/\/([^/?#\s]+)\s*$/);
  if (barra) return barra[1];
  // Formato SID: host:puerto:SID
  const sid = texto.match(/:[^:/]+:([^:/\s]+)$/);
  if (sid) return sid[1];
  return '';
}

export const CONFIG_DEFAULTS = { PORT_POR_DEFECTO, CONNECT_STRING_POR_DEFECTO };
