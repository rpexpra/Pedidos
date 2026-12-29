// Validación de entrada y error HTTP tipado.
// Todas las funciones lanzan HttpError(400, mensaje en español) ante datos inválidos.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

export const ESTADOS_PEDIDO = ['PENDIENTE', 'CONFIRMADO', 'PAGADO', 'ENVIADO', 'ENTREGADO', 'CANCELADO'];
export const METODOS_PAGO = ['EFECTIVO', 'TARJETA', 'TRANSFERENCIA'];
export const TIPOS_MOVIMIENTO = ['ENTRADA', 'SALIDA', 'AJUSTE_POS', 'AJUSTE_NEG'];
export const MAX_ID = 9999999999; // NUMBER(10)
export const MAX_ENTERO = 9999999999;

function esVacio(valor) {
  return valor === undefined || valor === null;
}

/** Valida que el cuerpo de la solicitud sea un objeto JSON (no arreglo, no null). */
export function requireBody(body) {
  if (
    body === null ||
    body === undefined ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.prototype.toString.call(body) !== '[object Object]'
  ) {
    throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON');
  }
  return body;
}

/**
 * Convierte un valor a entero estricto. Acepta números enteros y cadenas de dígitos.
 * @returns {number}
 */
export function parseInteger(valor, campo, { min = null, max = MAX_ENTERO } = {}) {
  let numero;
  if (typeof valor === 'number') {
    numero = valor;
  } else if (typeof valor === 'string' && /^[+-]?\d+$/.test(valor.trim())) {
    numero = Number(valor.trim());
  } else {
    throw new HttpError(400, `El campo ${campo} debe ser un número entero`);
  }
  if (!Number.isFinite(numero) || !Number.isInteger(numero)) {
    throw new HttpError(400, `El campo ${campo} debe ser un número entero`);
  }
  if (numero > max || numero < -MAX_ENTERO * 100) {
    throw new HttpError(400, `El campo ${campo} excede el rango permitido`);
  }
  if (min !== null && numero < min) {
    const mensaje =
      min === 1 ? `El campo ${campo} debe ser un entero mayor o igual a 1` : `El campo ${campo} debe ser mayor o igual a ${min}`;
    throw new HttpError(400, mensaje);
  }
  return numero;
}

/** Entero requerido en el cuerpo (null/undefined no permitidos). */
export function requiredInt(valor, campo, opciones = {}) {
  if (esVacio(valor) || valor === '') {
    throw new HttpError(400, `El campo ${campo} es obligatorio`);
  }
  return parseInteger(valor, campo, opciones);
}

/** Entero opcional; si viene vacío devuelve el valor por defecto. */
export function optionalInt(valor, campo, { porDefecto = null, ...opciones } = {}) {
  if (esVacio(valor) || valor === '') return porDefecto;
  return parseInteger(valor, campo, opciones);
}

/** Id numérico positivo (para params de ruta o campos como id_cliente). */
export function parseId(valor, campo = 'id') {
  return parseInteger(valor, campo, { min: 1, max: MAX_ID });
}

/** Número finito requerido (acepta número o cadena numérica). */
export function parseNumber(valor, campo, { min = null, max = 9999999999.99 } = {}) {
  let numero;
  if (typeof valor === 'number') {
    numero = valor;
  } else if (typeof valor === 'string' && valor.trim() !== '' && !Number.isNaN(Number(valor))) {
    numero = Number(valor);
  } else {
    throw new HttpError(400, `El campo ${campo} debe ser un número válido`);
  }
  if (!Number.isFinite(numero)) {
    throw new HttpError(400, `El campo ${campo} debe ser un número válido`);
  }
  if (min !== null && numero < min) {
    throw new HttpError(400, `El campo ${campo} debe ser mayor o igual a ${min}`);
  }
  if (max !== null && numero > max) {
    throw new HttpError(400, `El campo ${campo} excede el valor máximo permitido`);
  }
  return numero;
}

export function requiredNumber(valor, campo, opciones = {}) {
  if (esVacio(valor) || valor === '') {
    throw new HttpError(400, `El campo ${campo} es obligatorio`);
  }
  return parseNumber(valor, campo, opciones);
}

export function optionalNumber(valor, campo, { porDefecto = null, ...opciones } = {}) {
  if (esVacio(valor) || valor === '') return porDefecto;
  return parseNumber(valor, campo, opciones);
}

/** Cadena requerida: debe ser string, se recorta y se valida longitud. */
export function requiredString(valor, campo, { max = 4000, min = 1 } = {}) {
  if (esVacio(valor) || typeof valor !== 'string') {
    throw new HttpError(400, `El campo ${campo} es obligatorio`);
  }
  const texto = valor.trim();
  if (texto.length < min) {
    throw new HttpError(400, `El campo ${campo} es obligatorio`);
  }
  if (texto.length > max) {
    throw new HttpError(400, `El campo ${campo} no puede exceder ${max} caracteres`);
  }
  return texto;
}

/** Cadena opcional: '' / null / undefined => null; si viene, se recorta y valida longitud. */
export function optionalString(valor, campo, { max = 4000 } = {}) {
  if (esVacio(valor)) return null;
  if (typeof valor !== 'string') {
    throw new HttpError(400, `El campo ${campo} debe ser texto`);
  }
  const texto = valor.trim();
  if (texto === '') return null;
  if (texto.length > max) {
    throw new HttpError(400, `El campo ${campo} no puede exceder ${max} caracteres`);
  }
  return texto;
}

/** Booleano estricto para cuerpos JSON. */
export function requiredBoolean(valor, campo) {
  if (typeof valor !== 'boolean') {
    throw new HttpError(400, `El campo ${campo} debe ser verdadero o falso`);
  }
  return valor;
}

function normalizarEnum(valor, campo, permitidos) {
  if (typeof valor !== 'string') {
    throw new HttpError(400, `El campo ${campo} debe ser uno de: ${permitidos.join(', ')}`);
  }
  const texto = valor.trim().toUpperCase();
  if (!permitidos.includes(texto)) {
    throw new HttpError(400, `El campo ${campo} debe ser uno de: ${permitidos.join(', ')}`);
  }
  return texto;
}

/** Enum requerido (sin distinguir mayúsculas/minúsculas; devuelve en mayúsculas). */
export function requiredEnum(valor, campo, permitidos) {
  if (esVacio(valor) || valor === '') {
    throw new HttpError(400, `El campo ${campo} es obligatorio`);
  }
  return normalizarEnum(valor, campo, permitidos);
}

/** Filtro de query opcional con valores permitidos ('' / undefined => porDefecto). */
export function optionalEnum(valor, campo, permitidos, porDefecto = null) {
  if (esVacio(valor) || String(valor).trim() === '') return porDefecto;
  return normalizarEnum(String(valor), campo, permitidos);
}

/** Filtro de query de texto opcional (recorta; vacío => null). */
export function optionalQueryString(valor, campo, { max = 100 } = {}) {
  if (esVacio(valor)) return null;
  const texto = String(valor).trim();
  if (texto === '') return null;
  if (texto.length > max) {
    throw new HttpError(400, `El filtro ${campo} no puede exceder ${max} caracteres`);
  }
  return texto;
}

/** Filtro de query entero opcional (vacío => null). */
export function optionalQueryInt(valor, campo, opciones = {}) {
  if (esVacio(valor) || String(valor).trim() === '') return null;
  return parseInteger(String(valor).trim(), campo, opciones);
}

/**
 * Fecha en formato YYYY-MM-DD (filtros de reportes). Vacío => null.
 * Devuelve un Date local a la medianoche de esa fecha o lanza HttpError(400).
 */
export function parseDateOnly(valor, campo, { requerido = false } = {}) {
  if (esVacio(valor) || String(valor).trim() === '') {
    if (requerido) throw new HttpError(400, `El campo ${campo} es obligatorio`);
    return null;
  }
  if (typeof valor !== 'string') {
    throw new HttpError(400, `El campo ${campo} debe tener el formato YYYY-MM-DD`);
  }
  const texto = valor.trim();
  const m = texto.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw new HttpError(400, `El campo ${campo} debe tener el formato YYYY-MM-DD`);
  }
  const anio = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  if (anio < 1900 || anio > 9999 || mes < 1 || mes > 12 || dia < 1 || dia > 31) {
    throw new HttpError(400, `El campo ${campo} no es una fecha válida`);
  }
  const fecha = new Date(anio, mes - 1, dia, 0, 0, 0, 0);
  if (fecha.getFullYear() !== anio || fecha.getMonth() !== mes - 1 || fecha.getDate() !== dia) {
    throw new HttpError(400, `El campo ${campo} no es una fecha válida`);
  }
  return fecha;
}

/** Filtro de activo: 'S' (default), 'N' o 'TODOS' (devuelve tal cual en mayúsculas). */
export function parseFiltroActivo(valor, porDefecto = 'S') {
  if (esVacio(valor) || String(valor).trim() === '') return porDefecto;
  const texto = String(valor).trim().toUpperCase();
  if (!['S', 'N', 'TODOS'].includes(texto)) {
    throw new HttpError(400, 'El filtro activo debe ser S, N o TODOS');
  }
  return texto;
}

export default {
  HttpError,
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
};
