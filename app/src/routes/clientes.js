// Rutas de clientes: listar, crear, actualizar y activar/desactivar.

import express from 'express';
import { bindNum, bindOutNum, bindStr, queryOne, queryRows, withConnection } from '../db.js';
import {
  HttpError,
  optionalQueryString,
  optionalString,
  parseFiltroActivo,
  parseId,
  requiredBoolean,
  requiredString,
  requireBody,
} from '../validators.js';

const SELECT_CLIENTE = `
  SELECT id_cliente, documento, nombre, email, telefono, direccion, activo, creado_en
    FROM clientes`;

function mapCliente(fila) {
  if (!fila) return fila;
  return {
    ...fila,
    id_cliente: Number(fila.id_cliente),
    activo: fila.activo === 'S',
  };
}

async function leerCliente(conn, id) {
  const fila = await queryOne(conn, `${SELECT_CLIENTE} WHERE id_cliente = :id`, { id: bindNum(id) });
  return fila ? mapCliente(fila) : null;
}

function validarBodyCliente(body) {
  const b = requireBody(body);
  return {
    documento: requiredString(b.documento, 'documento', { max: 20 }),
    nombre: requiredString(b.nombre, 'nombre', { max: 120 }),
    email: optionalString(b.email, 'email', { max: 120 }),
    telefono: optionalString(b.telefono, 'telefono', { max: 30 }),
    direccion: optionalString(b.direccion, 'direccion', { max: 200 }),
  };
}

/** Convierte una violación de unicidad de Oracle en 409 con mensaje específico. */
function esDocumentoDuplicado(err) {
  return err?.errorNum === 1 || /ORA-00001/.test(String(err?.message || ''));
}

export default function crearClientesRouter() {
  const router = express.Router();

  // GET /api/clientes?q=&activo=S
  router.get('/clientes', async (req, res) => {
    const q = optionalQueryString(req.query.q, 'q', { max: 100 });
    const activo = parseFiltroActivo(req.query.activo, 'S');
    const condiciones = [];
    const binds = {};
    if (activo !== 'TODOS') {
      condiciones.push('activo = :activo');
      binds.activo = bindStr(activo);
    }
    if (q) {
      condiciones.push('(LOWER(documento) LIKE :q OR LOWER(nombre) LIKE :q OR LOWER(NVL(email, \' \')) LIKE :q)');
      binds.q = bindStr(`%${q.toLowerCase()}%`);
    }
    const where = condiciones.length ? ` WHERE ${condiciones.join(' AND ')}` : '';
    const filas = await withConnection((conn) =>
      queryRows(conn, `${SELECT_CLIENTE}${where} ORDER BY nombre ASC, id_cliente ASC`, binds)
    );
    res.json(filas.map(mapCliente));
  });

  // POST /api/clientes
  router.post('/clientes', async (req, res) => {
    const datos = validarBodyCliente(req.body);
    const cliente = await withConnection(async (conn) => {
      let id;
      try {
        const resultado = await conn.execute(
          `INSERT INTO clientes (id_cliente, documento, nombre, email, telefono, direccion, activo)
           VALUES (seq_clientes.nextval, :documento, :nombre, :email, :telefono, :direccion, 'S')
           RETURNING id_cliente INTO :id`,
          {
            documento: bindStr(datos.documento),
            nombre: bindStr(datos.nombre),
            email: bindStr(datos.email),
            telefono: bindStr(datos.telefono),
            direccion: bindStr(datos.direccion),
            id: bindOutNum(),
          }
        );
        const idCrudo = resultado.outBinds.id;
        id = Number(Array.isArray(idCrudo) ? idCrudo[0] : idCrudo);
      } catch (err) {
        if (esDocumentoDuplicado(err)) {
          throw new HttpError(409, `Ya existe un cliente con el documento ${datos.documento}`);
        }
        throw err;
      }
      const creado = await leerCliente(conn, id);
      if (!creado) throw new Error('No se pudo releer el cliente recién creado');
      return creado;
    });
    res.status(201).json(cliente);
  });

  // PUT /api/clientes/:id
  router.put('/clientes/:id', async (req, res) => {
    const id = parseId(req.params.id, 'id');
    const datos = validarBodyCliente(req.body);
    const cliente = await withConnection(async (conn) => {
      let resultado;
      try {
        resultado = await conn.execute(
          `UPDATE clientes
              SET documento = :documento,
                  nombre = :nombre,
                  email = :email,
                  telefono = :telefono,
                  direccion = :direccion
            WHERE id_cliente = :id`,
          {
            documento: bindStr(datos.documento),
            nombre: bindStr(datos.nombre),
            email: bindStr(datos.email),
            telefono: bindStr(datos.telefono),
            direccion: bindStr(datos.direccion),
            id: bindNum(id),
          }
        );
      } catch (err) {
        if (esDocumentoDuplicado(err)) {
          throw new HttpError(409, `Ya existe un cliente con el documento ${datos.documento}`);
        }
        throw err;
      }
      if (!resultado.rowsAffected) throw new HttpError(404, 'Cliente no encontrado');
      const actualizado = await leerCliente(conn, id);
      if (!actualizado) throw new HttpError(404, 'Cliente no encontrado');
      return actualizado;
    });
    res.json(cliente);
  });

  // PUT /api/clientes/:id/estado  body { activo: boolean }
  router.put('/clientes/:id/estado', async (req, res) => {
    const id = parseId(req.params.id, 'id');
    const body = requireBody(req.body);
    const activo = requiredBoolean(body.activo, 'activo');
    const cliente = await withConnection(async (conn) => {
      const existe = await queryOne(
        conn,
        'SELECT id_cliente FROM clientes WHERE id_cliente = :id FOR UPDATE',
        { id: bindNum(id) }
      );
      if (!existe) throw new HttpError(404, 'Cliente no encontrado');

      if (!activo) {
        const abiertos = await queryOne(
          conn,
          `SELECT COUNT(*) AS n
             FROM pedidos
            WHERE id_cliente = :id
              AND estado IN ('PENDIENTE', 'CONFIRMADO', 'PAGADO')`,
          { id: bindNum(id) }
        );
        if (Number(abiertos?.n ?? 0) > 0) {
          throw new HttpError(409, 'El cliente tiene pedidos abiertos; no se puede desactivar');
        }
      }

      await conn.execute(
        `UPDATE clientes SET activo = :activo WHERE id_cliente = :id`,
        { activo: bindStr(activo ? 'S' : 'N'), id: bindNum(id) }
      );
      const actualizado = await leerCliente(conn, id);
      if (!actualizado) throw new HttpError(404, 'Cliente no encontrado');
      return actualizado;
    });
    res.json(cliente);
  });

  return router;
}
